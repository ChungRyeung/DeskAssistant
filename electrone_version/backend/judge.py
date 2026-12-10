"""판정: 초안 검사(check), 관련 문서(related), 묻기(ask).

흐름은 앱 > 검열 > Qwen 이다.
  1. 내 PC 안: 원문 초안을 문장으로 나누고, AutoRAG(실패하면 로컬)로 원문 최신 문서에서 근거를 찾는다.
  2. 보내기 직전: 보낼 초안 문장과 근거 조각만 masker.Outbound 로 같은 가명표로 가린다.
  3. 보내기 전 검사: 가린 요청 본문 전체를 masker.outbound_check 로 다시 본다. 걸리면 보내지 않는다.
  4. Qwen(OpenAI 호환 /chat/completions)으로 판정하고, 답의 가명은 화면에서만 실명으로 되돌린다.
판정 규칙은 pipeline.evaluate_check 를 그대로 쓴다.
"""
import json
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

import config
import masker
import retrieval
import vault
from corpus import coverage
from pipeline import JUDGE_JSON_SCHEMA, JUDGE_SYSTEM_BASE, evaluate_check, gate_input

SEVERITY = {"BLOCKED": 0, "CONFLICT": 1, "OUTDATED_REF": 2, "RETRIEVAL_ONLY": 3,
            "NO_EVIDENCE": 4, "NORMAL": 5}

SYSTEM_PROMPT = JUDGE_SYSTEM_BASE + (
    "\n6. 23시 등 야간 시간대 배포도 야간 배포 규정의 적용 대상이다. "
    "날짜·요일·시간·형식·장소·담당이 최신 규정과 다르면 CONFLICT 다."
    "\n7. 후보 문장 앞의 [날짜 · 문서]는 그 문장이 정해진 날짜다. "
    "후보끼리 내용이 다르면 날짜가 더 최근인 후보가 최신 기준이다."
    "\n출력은 JSON 객체 하나다. CONFLICT·NORMAL 이면 {\"verdict\", \"sentence_id\"}, "
    "관련 후보가 없으면 {\"verdict\": \"UNRELATED\", \"evidence_id\": null, \"quote\": null}."
)

ASK_SYSTEM = (
    "당신은 사용자의 로컬 문서만 근거로 답하는 사서다.\n"
    "- 아래 [n] 번호가 붙은 근거 조각에 있는 내용만 쓴다. 각 문장 끝에 근거 번호를 [1]처럼 붙인다.\n"
    "- 근거에 없는 내용(특히 '왜')은 지어내지 말고 \"기록에서 찾지 못했어요\"라고 쓴다.\n"
    "- 이름·연락처는 가명 그대로 둔다. 한국어로 3~5문장 이내로 답한다."
)

# 추론형 모델은 temperature·seed 를 거절한다
REASONING_MODEL = re.compile(r"^(gpt-5|gpt-6|o\d)", re.I)

FAIL_TEXT = {
    "MASKING_BLOCKED": "실명이 섞여 보내지 않았어요",
    "AUTH": "판정 모델 키가 틀렸거나 권한이 없어요",
    "TIMEOUT": "판정 모델이 제때 답하지 않았어요",
    "CONNECTION": "판정 모델에 연결하지 못했어요",
    "HTTP": "판정 모델 서버가 오류를 돌려줬어요",
    "BAD_JSON": "판정 모델 응답을 읽지 못했어요",
}
FATAL = {"AUTH"}
_REASON_BY_CODE = {"MASKING_BLOCKED": "MASKING_BLOCKED", "AUTH": "QWEN_AUTH",
                   "TIMEOUT": "QWEN_TIMEOUT", "BAD_JSON": "QWEN_BAD_JSON"}

# 400 응답 본문에 이 말이 있으면 응답 형식(json_schema)을 거절한 것으로 본다
_FORMAT_REJECT = re.compile(r"response_format|json_schema|\bschema\b|structured output", re.I)
# 형식을 json_object 로 바꾼 (base, model). 프로세스 메모리에만 둔다
_FORMAT_FALLBACK = set()


# ── 모델 호출자 ─────────────────────────────────────────
class QwenCaller:
    def __init__(self, system=SYSTEM_PROMPT, schema=JUDGE_JSON_SCHEMA):
        s = config.load_settings()
        self.key = config.qwen_api_key()
        self.base = (s.get("qwen_base_url") or "").rstrip("/")
        self.model = s.get("qwen_model") or "qwen"
        mode = s.get("qwen_response_mode") or "json_schema"
        if mode == "json_schema" and (self.base, self.model) in _FORMAT_FALLBACK:
            mode = "json_object"
        self.mode = mode
        self.system, self.schema = system, schema
        self.tokens = 0
        self.last_error = None
        self.last_code = None
        self.fatal = None
        self.calls = []

    @property
    def ready(self):
        return bool(self.key and self.base)

    @property
    def usable(self):
        return self.ready and not self.fatal

    def _post(self, body):
        req = urllib.request.Request(
            f"{self.base}/chat/completions",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"Authorization": f"Bearer {self.key}",
                     "Content-Type": "application/json"},
            method="POST")
        with urllib.request.urlopen(req, timeout=25) as r:
            return json.loads(r.read().decode("utf-8"))

    def _fail(self, rec, code, detail=None):
        rec["code"] = code
        if detail:
            rec["detail"] = str(detail)[:160]
        self.last_code = code
        self.last_error = FAIL_TEXT[code] + (f" ({rec['detail']})" if detail else "")
        if code in FATAL:
            self.fatal = code

    def _check(self, body, rec):
        t0 = time.time()
        r = masker.outbound_check(json.dumps(body, ensure_ascii=False))
        rec["check_ms"] += int((time.time() - t0) * 1000)
        rec["checked"] = True
        if not r.get("ok"):
            rec["problems"] = r.get("problems") or []
            return False
        return True

    def _format(self, mode):
        if mode == "json_schema" and self.schema:
            return {"type": "json_schema",
                    "json_schema": {"name": "judge_verdict", "strict": True,
                                    "schema": self.schema}}
        return {"type": "json_object"}

    def _send(self, body, rec):
        t0 = time.time()
        rec["sent"] = True
        try:
            return self._post(body), None
        except urllib.error.HTTPError as e:
            try:
                text = e.read().decode("utf-8", errors="replace")
            except Exception:
                text = ""
            return None, ("http", e.code, text)
        except urllib.error.URLError as e:
            if isinstance(e.reason, TimeoutError):
                return None, ("timeout", None, str(e.reason))
            rec["sent"] = False
            return None, ("connection", None, str(e.reason))
        except TimeoutError as e:
            return None, ("timeout", None, str(e))
        except ValueError as e:
            return None, ("bad_json", None, str(e))
        except Exception as e:
            return None, ("other", None, str(e))
        finally:
            rec["http_ms"] += int((time.time() - t0) * 1000)

    def _fail_from(self, rec, err):
        kind, code, text = err
        if kind == "http":
            self._fail(rec, "AUTH" if code in (401, 403) else "HTTP", f"HTTP {code} {text}".strip())
        elif kind == "timeout":
            self._fail(rec, "TIMEOUT", text)
        elif kind == "connection":
            self._fail(rec, "CONNECTION", text)
        elif kind == "bad_json":
            self._fail(rec, "BAD_JSON", text)
        else:
            self._fail(rec, "HTTP", text)

    def chat(self, user_content, json_mode=True):
        rec = {"code": "OK", "sent": False, "checked": False, "check_ms": 0, "http_ms": 0}
        self.calls.append(rec)
        if self.fatal:
            rec["skipped"] = True
            self._fail(rec, self.fatal)
            return 0, None
        body = {"model": self.model,
                "messages": [{"role": "system", "content": self.system},
                             {"role": "user", "content": user_content}]}
        if not REASONING_MODEL.match(self.model):
            body["temperature"] = 0
            body["seed"] = 42
        mode = self.mode
        if json_mode:
            body["response_format"] = self._format(mode)
        if not self._check(body, rec):
            self._fail(rec, "MASKING_BLOCKED")
            return 0, None
        attempts = 1
        data, err = self._send(body, rec)
        if (err and err[0] == "http" and err[1] == 400 and json_mode
                and mode == "json_schema" and self.schema and _FORMAT_REJECT.search(err[2] or "")):
            self.mode = "json_object"
            _FORMAT_FALLBACK.add((self.base, self.model))
            body = {**body, "response_format": {"type": "json_object"}}
            rec["format_fallback"] = True
            if not self._check(body, rec):
                self._fail(rec, "MASKING_BLOCKED")
                return attempts, None
            attempts = 2
            data, err = self._send(body, rec)
        if err:
            self._fail_from(rec, err)
            return (attempts if rec["sent"] else 0), None
        self.tokens += (data.get("usage") or {}).get("total_tokens") or 0
        content = data["choices"][0]["message"]["content"]
        if not json_mode:
            return attempts, content
        s = (content or "").strip()
        s = re.sub(r"^```(?:json)?\s*", "", s)
        s = re.sub(r"\s*```$", "", s)
        try:
            return attempts, json.loads(s)
        except ValueError:
            self._fail(rec, "BAD_JSON", "JSON 아님")
            return attempts, None

    def judge(self, user_payload):
        return self.chat(json.dumps(user_payload, ensure_ascii=False))

    def send_summary(self):
        out = {"checked": 0, "blocked": 0, "sent": 0, "unverified": 0, "skipped": 0,
               "check_ms": 0, "http_ms": 0}
        for c in self.calls:
            out["checked"] += bool(c.get("checked"))
            out["blocked"] += c.get("code") == "MASKING_BLOCKED"
            out["sent"] += bool(c.get("sent"))
            out["unverified"] += bool(c.get("sent")) and not c.get("checked")
            out["skipped"] += bool(c.get("skipped"))
            out["check_ms"] += c.get("check_ms") or 0
            out["http_ms"] += c.get("http_ms") or 0
        return out


def _fix_reason(res, caller, calls):
    """evaluate_check 가 모든 전송 실패를 QWEN_TRANSPORT_ERROR·QWEN_KEY_MISSING 으로 적는 것을
    그 문장의 호출 기록에 있는 실제 실패 코드로 바꾼다."""
    if res.get("degraded_reason") not in ("QWEN_TRANSPORT_ERROR", "QWEN_KEY_MISSING"):
        return res
    code = next((c.get("code") for c in reversed(calls) if c.get("code") != "OK"), None)
    if code is None and res["degraded_reason"] == "QWEN_KEY_MISSING" and getattr(caller, "fatal", None):
        code = caller.fatal
    if code in _REASON_BY_CODE:
        res["degraded_reason"] = _REASON_BY_CODE[code]
    return res


# ── 문장 나누기 ─────────────────────────────────────────
MAX_CLAIMS = 8
_SPLIT = re.compile(r"(?<=[.!?。])\s+|\n+")
_GREETING = re.compile(
    r"^(\S{1,12}\s?(님|씨|여러분)\s?,?\s*)?"
    r"(안녕하세요|안녕하십니까|안녕하신가요|반갑습니다|좋은\s?(아침|하루|오후)(입니다|이에요|예요)?)"
    r"[\s!.~^]*$")
_CLOSING_TAIL = re.compile(
    r"(감사합니다|감사드립니다|고맙습니다|수고하세요|수고하십시오|수고\s?많으십니다|수고\s?많으셨습니다|"
    r"좋은\s?하루\s?(되세요|보내세요)|잘\s?부탁드립니다|이상입니다)[\s!.~^]*$")


def _is_greeting(sentence):
    s = sentence.strip()
    if _GREETING.match(s):
        return True
    m = _CLOSING_TAIL.search(s)
    if not m:
        return False
    head = re.sub(r"\s+", "", s[:m.start()])
    return len(head) <= 8 and not re.search(r"\d", head)


def split_claims_info(text):
    parts = [p.strip() for p in _SPLIT.split(text or "")]
    parts = [p for p in parts if len(re.sub(r"\s", "", p)) >= 6 or _is_greeting(p)]
    greetings = [p for p in parts if _is_greeting(p)]
    parts = [p for p in parts if not _is_greeting(p)]
    if not parts and not greetings:
        t = (text or "").strip()
        parts = [t] if t and not _is_greeting(t) else []
        if t and _is_greeting(t):
            greetings = [t]
    return {"claims": parts[:MAX_CLAIMS], "truncated": max(0, len(parts) - MAX_CLAIMS),
            "greetings": len(greetings)}


def split_claims(text):
    return split_claims_info(text)["claims"]


# ── 근거 표시·이력 도우미 ───────────────────────────────
def _history_for(doc_id, chunk_text):
    hs = vault.history_db().get(doc_id) or []
    return sorted(hs, key=lambda h: -coverage(chunk_text or "", h.get("new_rule") or ""))


def _change_context(doc_id, chunk_text):
    hs = _history_for(doc_id, chunk_text)
    if hs and coverage(chunk_text or "", hs[0].get("new_rule") or "") >= 0.5:
        return hs[0]
    return None


def _display_evidence(ev):
    rec = retrieval.record_for_evidence(ev.get("evidence_id")) or {}
    return {**ev,
            "quoted_span": rec.get("text") or ev.get("quoted_span") or "",
            "title": rec.get("title") or ev.get("doc_id"),
            "date": rec.get("date"), "para": rec.get("para"),
            "section": rec.get("section") or "", "version": rec.get("version") or ev.get("version"),
            "file": rec.get("file"), "original": rec.get("original"), "kind": rec.get("kind")}


def _restore_hist(h):
    """이력은 원문으로 저장된다. 예전 데이터(가린 글)가 섞여 있어도 보이게 되돌린다."""
    out = dict(h)
    for k in ("previous_rule", "new_rule", "reason", "title"):
        if out.get(k):
            out[k] = masker.restore(out[k])
    return out


def _outbound_caller(caller, hits, ob):
    """근거에 날짜·제목을 붙인 뒤, 보내기 직전에 초안과 근거를 함께 가린다(앱 > 검열 > Qwen)."""
    by_ev = {h["_rec"].get("evidence_id"): h["_rec"] for h in hits}

    def call(payload):
        cands = []
        for c in payload.get("candidates") or []:
            rec = by_ev.get(c.get("evidence_id"))
            if rec:
                # 제목과 조각을 따로 가린다: 문서를 넣을 때 미리 훑어 둔 결과(캐시)를 그대로 쓸 수 있다
                label = Path(rec.get("original") or rec.get("file") or "").name
                text = f"[{rec.get('date')} · {ob(rec.get('title') or '', label=label)}] {ob(rec.get('text') or '', label=label)}"
            else:
                text = ob(c.get("text") or "")
            cands.append({**c, "text": text})
        masked = {**payload, "draft": ob(payload.get("draft") or "", label="초안 검사"),
                  "candidates": cands}
        return caller.judge(masked)
    return call


# ── 판정 근거 고르기 ────────────────────────────────────
NOTICE_TITLE = re.compile(r"안내|공지|공고|변경|시행|개정|지침|규정|기준|방침")
REPLY_TITLE = re.compile(r"^\s*(\[[^\]]*\]\s*)?(re|fw|fwd|답장|회신|전달)\s*:", re.I)


def ref_reason(claim, rec):
    if rec.get("kind") == "chat":
        return "AI 대화"
    title = rec.get("title") or ""
    if REPLY_TITLE.search(title) or (rec.get("fmt") == "메일" and not NOTICE_TITLE.search(title)):
        return "주고받은 메일"
    text = rec.get("text") or ""
    if coverage(claim, text) >= 0.9 and coverage(text, claim) >= 0.9:
        return "검사한 글과 같은 글"
    return None


def judge_search(claim, top_k):
    sr = retrieval.search(claim, top_k + 4)
    keep, refs, seen = [], [], set()
    for h in sr["hits"]:
        why = ref_reason(claim, h["_rec"])
        if why is None:
            keep.append(h)
            continue
        r = h["_rec"]
        if r.get("doc_id") in seen or len(refs) >= 3:
            continue
        seen.add(r.get("doc_id"))
        refs.append({"why": why, "title": r.get("title") or "", "date": r.get("date"),
                     "kind": r.get("kind"), "file": r.get("file"), "original": r.get("original"),
                     "evidence_id": r.get("evidence_id")})
    keep = keep[:top_k]
    return {**sr, "hits": keep, "vault_map": retrieval.vault_map_for(keep), "refs": refs}


# ── 문장 하나 판정 ─────────────────────────────────────
def evaluate_one(raw_claim, caller, post_cut, hits_override=None, top_k=3, base_sr=None, ob=None):
    """원문 문장 하나를 원문 근거와 대조한다. Qwen 으로 나가는 글만 ob 로 가린다."""
    ob = ob if ob is not None else masker.Outbound("초안 검사")
    claim = retrieval.normalize_query(raw_claim)
    if hits_override is not None and base_sr is not None:
        sr = {**base_sr, "hits": hits_override, "vault_map": retrieval.vault_map_for(hits_override)}
    else:
        sr = judge_search(claim, top_k)
        if hits_override is not None:
            sr = {**sr, "hits": hits_override, "vault_map": retrieval.vault_map_for(hits_override)}
    hdb = {h["_rec"]["doc_id"]: _history_for(h["_rec"]["doc_id"], h["_rec"]["text"]) for h in sr["hits"]}
    usable = caller is not None and getattr(caller, "usable", caller.ready)
    n0 = len(caller.calls) if isinstance(getattr(caller, "calls", None), list) else None
    res = evaluate_check(raw_query=claim, raw_autorag_hits=sr["hits"], vault_map=sr["vault_map"],
                         qwen_api_key=caller.key if usable else None,
                         qwen_caller=_outbound_caller(caller, sr["hits"], ob) if usable else None,
                         backend=sr["backend"], post_cut_mode=post_cut, history_db=hdb,
                         masking_connected=True, mask_last=True)
    if n0 is not None:
        _fix_reason(res, caller, caller.calls[n0:])
    if res["judgment"] == "CONFLICT" and not res["history"] and res["evidence"]:
        ev0 = res["evidence"][0]
        hs = hdb.get(ev0["doc_id"])
        if hs:
            h0 = hs[0]
            pc = coverage(raw_claim, h0.get("previous_rule") or "")
            nc = coverage(raw_claim, ev0.get("quoted_span") or "")
            if pc >= 0.35 and pc >= nc + 0.1:
                res["judgment"] = "OUTDATED_REF"
                res["history"] = [h0]
                res["outdated_by"] = "previous_rule_match"
    return res, sr


# ── 옛 문서 정상 접기·카드 순서 ─────────────────────────
FIRM = ("CONFLICT", "OUTDATED_REF")


def _ev_date(item):
    ev = item.get("evidence") or []
    return (ev[0].get("date") if ev else None) or ""


def settle_claim(out):
    firm = [it for it in out if it.get("judgment") in FIRM]
    if not firm:
        return out
    newest_firm = max(_ev_date(it) for it in firm)
    head = firm[0]
    kept = []
    for it in out:
        if it.get("judgment") == "NORMAL" and _ev_date(it) <= newest_firm:
            ev = (it.get("evidence") or [{}])[0]
            head.setdefault("folded", []).append({
                "judgment": "NORMAL", "title": ev.get("title"), "date": ev.get("date"),
                "evidence_id": ev.get("evidence_id"), "quote": ev.get("quoted_span")})
            head["qwen_attempts"] = (head.get("qwen_attempts") or 0) + (it.get("qwen_attempts") or 0)
            head["_ms"] = (head.get("_ms") or 0) + (it.get("_ms") or 0)
            if it.get("refs") and not head.get("refs"):
                head["refs"] = it["refs"]
            continue
        kept.append(it)
    normals = [it for it in kept if it.get("judgment") == "NORMAL"]
    if normals:
        newest = max(normals, key=_ev_date)
        nd = _ev_date(newest)
        ev = (newest.get("evidence") or [{}])[0]
        for it in kept:
            if it.get("judgment") in FIRM and _ev_date(it) < nd:
                it["newer_normal"] = {"title": ev.get("title"), "date": ev.get("date")}
    return kept


def _order_items(items):
    """심각도로 안정 정렬한 뒤, 같은 문장의 카드끼리는 근거 날짜가 새 카드가 앞에 오게
    그 문장 카드들이 차지한 자리 안에서만 바꾼다."""
    ranked = sorted(items, key=lambda it: SEVERITY.get(it["kind"], 9))
    slots = {}
    for i, it in enumerate(ranked):
        slots.setdefault(it["_claim_idx"], []).append(i)
    out = list(ranked)
    for idx, pos in slots.items():
        cards = sorted((ranked[i] for i in pos), key=lambda it: _ev_date(it), reverse=True)
        for p, card in zip(pos, cards):
            out[p] = card
    return ranked, out


def _backend_union(backends):
    used = {b for b in backends if b}
    if used == {"autorag", "local"}:
        return "autorag+local"
    return next(iter(used)) if used else None


def _engine_label(backend):
    return {"autorag": "AutoRAG", "local": "로컬 검색",
            "autorag+local": "AutoRAG+로컬 검색"}.get(backend, "로컬 검색")


# ── 초안 검사 ───────────────────────────────────────────
CHECKS = config.PRIVATE / "checks.json"


def _log_check(draft, out):
    items = config.read_json(CHECKS, [])
    if not isinstance(items, list):
        items = []
    items.insert(0, {"id": out.get("check_id"), "t": time.time(), "text": draft[:400],
                     "summary": out.get("summary") or {}, "status": out.get("status")})
    config.write_json(CHECKS, items[:50])


def recent_checks(limit=10):
    items = config.read_json(CHECKS, [])
    return items[:limit] if isinstance(items, list) else []


def check(draft, mode="claims", origin="main"):
    s = config.load_settings()
    draft = (draft or "").strip()
    steps = []
    t_all = time.time()
    caller = QwenCaller()
    ob = masker.Outbound("초안 검사", "초안 검사")
    pv = masker.preview_mask(draft)          # 화면 표시용(보류함·통계는 건드리지 않음)
    base = {"check_id": f"c{int(time.time() * 1000)}", "draft": draft,
            "masked_draft": pv["masked"], "origin": origin,
            "pairs": [{"token": x["token"], "real": x["real"], "kind": x["kind"], "hold": x["hold"]}
                      for x in pv["spans"]]}

    # 가린 뒤에도 남는 금지 표식(시험 표식 등)이 있으면 아무것도 보내지 않는다
    g = gate_input(pv["masked"], masking_connected=True)
    if draft and not g["allowed"]:
        out = {**base, "status": "BLOCKED", "judgment": None, "block_reason": g["block_reason"],
               "no_evidence_reason": None, "degraded_reason": None, "evidence": [], "history": [],
               "qwen_attempts": 0, "items": [], "summary": {"BLOCKED": 1}, "sent_pairs": [],
               "holds": [], "backend": None, "model_ready": caller.ready, "model": caller.model,
               "steps": [{"key": "final", "title": "보내기 전 검사", "where": "local", "ok": False,
                          "verdict": "차단", "checked": 1, "blocked": 1, "sent": 0, "unverified": 0,
                          "skipped": 0, "problems": ["가린 뒤에도 남는 금지 표식"],
                          "detail": "실명이 남아 있으면 보내지 않아요"}],
               "ms": int((time.time() - t_all) * 1000)}
        _log_check(draft, out)
        return out

    # 1) 쟁점 나누기 (원문)
    if mode == "single":
        sp = {"claims": [draft] if draft else [], "truncated": 0, "greetings": 0}
    else:
        sp = split_claims_info(draft)
    claims = sp["claims"]

    # 2) 내 PC 안에서 근거 찾기 → 3) 보내기 직전에 가리기 → 4) 검사 → 5) Qwen 판정
    post_cut = s.get("post_cut_mode") or "lexical_gate"
    top_k = 3 if mode == "single" else 6
    work, judge_ms, backends, searches = [], 0, [], 0
    for ci, c in enumerate(claims):
        tc = time.time()
        res, sr = evaluate_one(c, caller, post_cut, top_k=top_k, ob=ob)
        searches += 1
        backends.append(sr["backend"])
        mine = [[res, sr, sr["ms"]]]
        usable = getattr(caller, "usable", caller.ready)
        if mode != "single" and usable and res["judgment"] in ("CONFLICT", "OUTDATED_REF", "NORMAL", "NO_EVIDENCE"):
            seen = {e["evidence_id"] for e in res["evidence"]}
            rest = [h for h in sr["hits"] if h["_rec"]["evidence_id"] not in seen]
            if res["judgment"] == "NO_EVIDENCE":
                rest = rest[3:]
            for _ in range(2):
                if not rest:
                    break
                res2, sr2 = evaluate_one(c, caller, post_cut, hits_override=rest[:3], base_sr=sr, ob=ob)
                new_ev = {e["evidence_id"] for e in res2["evidence"]}
                if res2["judgment"] in ("CONFLICT", "OUTDATED_REF", "NORMAL") and not (new_ev & seen):
                    if res["judgment"] == "NO_EVIDENCE":
                        mine[-1] = [res2, sr2, sr["ms"]]
                        res = res2
                    else:
                        mine.append([res2, sr2, 0])
                    seen |= new_ev
                else:
                    res["qwen_attempts"] += res2["qwen_attempts"]
                rest = rest[3:]
        judge_ms += int((time.time() - tc) * 1000) - sr["ms"]
        for r, srx, ms in mine:
            work.append((ci, c, r, srx, ms))

    by_claim = {}
    for ci, c, res, sr, ms in work:
        kind = res["judgment"] or res["status"]
        ev = [_display_evidence(e) for e in res["evidence"]]
        cc = None
        if res["judgment"] == "CONFLICT" and res["evidence"]:
            h = _change_context(res["evidence"][0]["doc_id"], res["evidence"][0]["quoted_span"])
            cc = _restore_hist(h) if h else None
        item = {k: res[k] for k in ("status", "judgment", "block_reason", "no_evidence_reason",
                                     "degraded_reason", "qwen_attempts") if k in res}
        for k in ("attached_from_sentence_id", "outdated_by"):
            if k in res:
                item[k] = res[k]
        item.update({
            "kind": kind, "claim": c, "claim_masked": masker.preview_mask(c)["masked"],
            "evidence": ev,
            "history": [_restore_hist(h) for h in res["history"]], "change_context": cc,
            "candidates": [{"title": h["_rec"].get("title") or "",
                            "date": h["_rec"].get("date"),
                            "score": round(float(h.get("score") or 0), 3),
                            "evidence_id": h["_rec"].get("evidence_id")} for h in sr["hits"]],
            "_claim_idx": ci, "_ms": ms,
        })
        lst = by_claim.setdefault(ci, [])
        if not lst and sr.get("refs"):
            item["refs"] = sr["refs"]
        lst.append(item)

    items = []
    for ci in sorted(by_claim):
        settled = settle_claim(by_claim[ci])
        if settled and by_claim[ci] and by_claim[ci][0].get("refs") and not settled[0].get("refs"):
            settled[0]["refs"] = by_claim[ci][0]["refs"]
        items.extend(settled)

    attempts = sum(it.get("qwen_attempts") or 0 for it in items)
    retr_ms = sum(it.get("_ms") or 0 for it in items)
    backend = _backend_union(backends)
    found = []
    for it in items:
        for cd in it["candidates"]:
            if cd["evidence_id"] not in {f["evidence_id"] for f in found}:
                found.append(cd)
    ss = caller.send_summary() if hasattr(caller, "send_summary") else \
        {"checked": 0, "blocked": 0, "sent": 0, "unverified": 0, "skipped": 0, "check_ms": 0, "http_ms": 0}
    problems = []
    for c in getattr(caller, "calls", None) or []:
        if isinstance(c, dict):
            problems += c.get("problems") or []
    if ss["unverified"] > 0:
        verdict = "미확인"
    elif ss["blocked"] > 0:
        verdict = "차단"
    elif ss["checked"] > 0:
        verdict = "통과"
    else:
        verdict = "보낸 요청 없음"
    obs = ob.summary()
    eng = masker.engine_status()
    steps.append({"key": "retrieve", "title": f"{_engine_label(backend)}로 근거 찾기",
                  "engine": _engine_label(backend), "where": "local", "ms": retr_ms,
                  "searches": searches, "found": found[:6],
                  "detail": "내 PC 문서 원문에서 문장마다 최신 기준을 찾아요",
                  "claims": len(claims), "truncated": sp["truncated"], "greetings": sp["greetings"]})
    steps.append({"key": "mask", "title": "보내기 직전에 가리기", "engine": eng["engine"],
                  "where": "local", "ms": obs["ms"], "count": obs["count"], "groups": obs["groups"],
                  "holds": obs["holds"], "pairs": ob.pairs(),
                  "detail": "Qwen에 보낼 문장과 근거 조각의 개인정보를 가명으로 바꿔요"})
    steps.append({"key": "final", "title": "보내기 전 검사", "engine": "로컬", "where": "local",
                  "ok": ss["blocked"] == 0 and ss["unverified"] == 0, "verdict": verdict,
                  "checked": ss["checked"], "blocked": ss["blocked"], "sent": ss["sent"],
                  "unverified": ss["unverified"], "skipped": ss["skipped"],
                  "ms": ss.get("check_ms", 0), "problems": problems,
                  "detail": "실명이 남아 있으면 보내지 않아요"})
    steps.append({"key": "judge", "title": "Qwen API로 판정", "engine": caller.model if caller.ready
                  else "Qwen 미연결 · 검색 근거만", "where": "remote",
                  "ms": max(0, judge_ms), "http_ms": ss.get("http_ms", 0), "attempts": attempts,
                  "error": caller.last_error, "code": getattr(caller, "last_code", None),
                  "tokens": caller.tokens, "detail": "가명 글만 받아 최신 기준과 대조해요"})
    steps.append({"key": "restore", "title": "실명 되돌리기", "engine": "로컬 · 받침 교정",
                  "where": "local", "pairs": ob.pairs(),
                  "detail": "결과의 가명은 이 화면에서만 실명으로 바꿔요"})

    ranked, shown = _order_items(items)
    primary = ranked[0] if ranked else {}
    for it in shown:
        it.pop("_claim_idx", None)
        it.pop("_ms", None)
    summary = {}
    for it in shown:
        summary[it["kind"]] = summary.get(it["kind"], 0) + 1
    out = {**base,
           "status": primary.get("status", "OK"),
           "judgment": primary.get("judgment"),
           "block_reason": primary.get("block_reason"),
           "no_evidence_reason": primary.get("no_evidence_reason"),
           "degraded_reason": primary.get("degraded_reason"),
           "evidence": primary.get("evidence") or [],
           "history": primary.get("history") or [],
           "qwen_attempts": attempts,
           "sent_pairs": ob.pairs(), "holds": ob.holds, "mask_summary": obs,
           "items": shown, "summary": summary, "steps": steps,
           "claims_truncated": sp["truncated"], "greetings": sp["greetings"],
           "backend": backend or "local", "searches": searches,
           "tokens": caller.tokens, "model_ready": caller.ready, "model": caller.model,
           "ms": int((time.time() - t_all) * 1000)}
    if draft:
        _log_check(draft, out)
    return out


# ── 관련 문서 (내 PC 안에서만. 밖으로 나가지 않으므로 가리지 않는다) ──
def related(text, top_k=6):
    sr = retrieval.search(text, top_k)
    hdb = vault.history_db()
    items = []
    for h in sr["hits"]:
        r = h["_rec"]
        items.append({"title": r.get("title") or "", "quote": r.get("text") or "",
                      "kind": r.get("kind"), "date": r.get("date"), "version": r.get("version"),
                      "evidence_id": r.get("evidence_id"), "score": round(float(h.get("score") or 0), 3),
                      "file": r.get("file"), "original": r.get("original"), "doc_id": r.get("doc_id"),
                      "para": r.get("para"),
                      "history": [_restore_hist(x) for x in (hdb.get(r.get("doc_id")) or [])[:3]],
                      "has_history": bool(hdb.get(r.get("doc_id")))})
    return {"items": items, "backend": sr["backend"], "ms": sr["ms"]}


# ── 묻기 ────────────────────────────────────────────────
_ASK_SPLIT = re.compile(r"(?<=[.!?。])\s+|(?<=[요다])\s+(?!\[\d)")
_CITE = re.compile(r"\[(\d+)\]")


def ask(question, top_k=6):
    t0 = time.time()
    question = (question or "").strip()
    sr = retrieval.search(question, top_k)
    steps = [{"key": "retrieve", "title": "키워드+의미 검색" if sr["backend"] == "autorag" else "로컬 검색",
              "where": "local", "ms": sr["ms"], "n": len(sr["hits"])}]
    sources = []
    for i, h in enumerate(sr["hits"], 1):
        r = h["_rec"]
        sources.append({"n": i, "title": r.get("title") or "", "quote": r.get("text") or "",
                        "date": r.get("date"), "kind": r.get("kind"), "file": r.get("file"),
                        "original": r.get("original"), "doc_id": r.get("doc_id"),
                        "version": r.get("version"), "para": r.get("para")})
    hdb = vault.history_db()
    hist_refs = []
    for src in sources[:3]:
        hist_refs.extend((hdb.get(src["doc_id"]) or [])[:2])
    caller = QwenCaller(system=ASK_SYSTEM, schema=None)
    ob = masker.Outbound("파일 관리자에 묻기", "묻기")
    answer, cited, attempts, masked_q = None, [], 0, masker.preview_mask(question)["masked"]
    if sources and caller.ready:
        tm = time.time()
        masked_q = ob(question, label="묻기")
        lines = [f"[{x['n']}] ({x['date']}) {ob(x['quote'], label=Path(x['original'] or x['file'] or '').name)}"
                 for x in sources]
        for h in hist_refs:
            lines.append(f"[이력] {h.get('effective_date')} {ob(h.get('previous_rule') or '')} → "
                         f"{ob(h.get('new_rule') or '')} (이유: {ob(h.get('reason') or '') or '기록 없음'})")
        steps.append({"key": "mask", "title": "보내기 직전에 가리기", "where": "local",
                      "ms": int((time.time() - tm) * 1000), "count": ob.summary()["count"]})
        attempts, raw = caller.chat(f"질문: {masked_q}\n\n근거:\n" + "\n".join(lines), json_mode=False)
        if raw:
            kept = [p for p in _ASK_SPLIT.split(raw.strip()) if _CITE.search(p) or "찾지 못" in p]
            nums = [int(n) for p in kept for n in _CITE.findall(p)]
            if nums and all(1 <= n <= len(sources) for n in nums):
                answer = masker.restore(" ".join(kept))
                cited = sorted(set(nums))
            elif any("찾지 못" in p for p in kept):
                answer = masker.restore(" ".join(kept))
    ss = caller.send_summary()
    steps.append({"key": "judge", "title": "답 쓰기 · 근거 없는 문장 빼기", "where": "remote",
                  "ms": int((time.time() - t0) * 1000), "attempts": attempts,
                  "error": caller.last_error if caller.ready else "Qwen 미연결",
                  "checked": ss["checked"], "blocked": ss["blocked"], "sent": ss["sent"]})
    err = None
    if sources and answer is None:
        if not caller.ready:
            err = "Qwen이 연결되지 않았어요 (설정에서 키를 넣어 주세요)"
        elif caller.last_error:
            err = caller.last_error   # 키 오류·시간 초과·보내기 전 검사 차단 등: '답 없음'과 구분한다
    return {"question": question, "answer": answer, "cited": cited, "sources": sources, "error": err,
            "history": [_restore_hist(h) for h in hist_refs], "masked_question": masked_q,
            "sent_pairs": ob.pairs(), "steps": steps, "model_ready": caller.ready,
            "model": caller.model, "backend": sr["backend"]}


# ── 액션 링 작업 도우미 (고친 문장·발표자 노트·형식 바꾸기) ──────
ASSIST_SYSTEM = (
    "당신은 사용자의 글을 다듬는 도우미다. 지시한 결과 글만 출력하고 설명·인사·따옴표·머리말을 붙이지 않는다. "
    "인물_A·전화_1·회사_B 같은 가명은 고치지 말고 그대로 둔다."
)
ASSIST_TASK = {
    "rewrite": "아래 [근거]의 최신 기준과 어긋나지 않게 [글]을 고쳐 써라. 근거와 관계없는 부분은 바꾸지 않는다. 근거가 없으면 [글]을 그대로 출력한다.",
    "notes": "[글]을 발표자 노트로 요약하라. '- '로 시작하는 3줄 이내, 한 줄 40자 이내.",
    "tone": "[글]의 내용은 그대로 두고 문체만 '{option}'(으)로 바꿔라.",
}


def assist(kind, text, option=None):
    """고른 글로 하는 작은 작업. Qwen 으로 나가는 글만 보내기 직전에 가리고, 답은 되돌려 보여 준다."""
    text = (text or "").strip()
    if kind not in ASSIST_TASK or not text:
        raise ValueError("할 수 없는 작업이에요")
    t0 = time.time()
    evidence = []
    if kind == "rewrite":
        sr = retrieval.search(text, 3)
        evidence = [{"title": h["_rec"].get("title"), "date": h["_rec"].get("date"),
                     "text": h["_rec"].get("text"), "file": h["_rec"].get("file"),
                     "original": h["_rec"].get("original"), "version": h["_rec"].get("version")}
                    for h in sr["hits"] if coverage(text, h["_rec"].get("text") or "") >= 0.1]
    caller = QwenCaller(system=ASSIST_SYSTEM, schema=None)
    if not caller.ready:
        return {"kind": kind, "result": None, "error": "Qwen이 연결되지 않았어요 (설정에서 키를 넣어 주세요)",
                "evidence": evidence, "sent_pairs": [], "model_ready": False}
    ob = masker.Outbound("액션 링 작업", kind)
    task = ASSIST_TASK[kind].format(option=option or "합니다체")
    body = f"{task}\n\n[글]\n{ob(text, label='고른 글')}"
    if evidence:
        body += "\n\n[근거]\n" + "\n".join(
            f"- ({e['date']} · {ob(e['title'] or '')}) {ob(e['text'] or '')}" for e in evidence)
    attempts, raw = caller.chat(body, json_mode=False)
    result = masker.restore((raw or "").strip().strip('"').strip()) if raw else None
    ss = caller.send_summary()
    return {"kind": kind, "result": result, "error": None if raw else (caller.last_error or "답을 받지 못했어요"),
            "evidence": evidence, "sent_pairs": ob.pairs(), "masked_text": ob(text),
            "checked": ss["checked"], "blocked": ss["blocked"], "attempts": attempts,
            "model": caller.model, "model_ready": True, "ms": int((time.time() - t0) * 1000)}
