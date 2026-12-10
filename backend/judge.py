"""판정: 초안 검사(check).

흐름은 앱 > 검열 > Qwen 이다.
  1. 내 PC 안: 원문 초안을 문장으로 나누고, AutoRAG(실패하면 로컬)로 원문 최신 문서에서 근거를 찾는다.
  2. 보내기 직전: 보낼 초안 문장과 근거 조각만 masker.Outbound 로 같은 가명표로 가린다.
  3. 보내기 전 검사: 가린 요청 본문 전체를 masker.outbound_check 로 다시 본다. 걸리면 보내지 않는다.
  4. Qwen(OpenAI 호환 /chat/completions)으로 판정하고, 답의 가명은 화면에서만 실명으로 되돌린다.
판정 규칙은 pipeline.evaluate_check 를 그대로 쓴다.
"""
import re
import time
from pathlib import Path

import config
import masker
import retrieval
import vault
from corpus import coverage
from pipeline import JUDGE_JSON_SCHEMA, JUDGE_SYSTEM_BASE, evaluate_check, gate_input
from qwen import QwenCaller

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

_REASON_BY_CODE = {"MASKING_BLOCKED": "MASKING_BLOCKED", "AUTH": "QWEN_AUTH",
                   "TIMEOUT": "QWEN_TIMEOUT", "BAD_JSON": "QWEN_BAD_JSON"}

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


def restore_hist(h):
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
                         backend=sr["backend"], post_cut_mode=post_cut, history_db=hdb)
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
    caller = QwenCaller(SYSTEM_PROMPT, JUDGE_JSON_SCHEMA)
    ob = masker.Outbound("초안 검사", "초안 검사")
    pv = masker.preview_mask(draft)          # 화면 표시용(보류함·통계는 건드리지 않음)
    base = {"check_id": f"c{int(time.time() * 1000)}", "draft": draft,
            "masked_draft": pv["masked"], "origin": origin,
            "pairs": [{"token": x["token"], "real": x["real"], "kind": x["kind"], "hold": x["hold"]}
                      for x in pv["spans"]]}

    # 가린 뒤에도 남는 금지 표식(시험 표식 등)이 있으면 아무것도 보내지 않는다
    g = gate_input(pv["masked"])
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
            cc = restore_hist(h) if h else None
        item = {k: res[k] for k in ("status", "judgment", "block_reason", "no_evidence_reason",
                                     "degraded_reason", "qwen_attempts") if k in res}
        for k in ("attached_from_sentence_id", "outdated_by"):
            if k in res:
                item[k] = res[k]
        item.update({
            "kind": kind, "claim": c, "claim_masked": masker.preview_mask(c)["masked"],
            "evidence": ev,
            "history": [restore_hist(h) for h in res["history"]], "change_context": cc,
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
