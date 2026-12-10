"""규칙 기반 가명 처리·복원·보류함·내보내기 전 재검사.

내 PC 안에서 개인정보·비밀값을 가명(인물_A, 전화_1 …)으로 바꾸고 되돌린다.
같은 실명은 어디서나 같은 가명을 쓴다.
"""
import datetime
import os
import re
import sys
import threading
import time
import uuid
from dataclasses import replace
from pathlib import Path

import config
from pipeline import FORBIDDEN_PATTERNS, restore_korean_josa, verify_outbound_safe  # noqa: F401

MAPPING_FILE = config.PRIVATE / "mapping.json"
RULES_FILE = config.PRIVATE / "masking-rules.json"
HOLD_FILE = config.PRIVATE / "hold.json"
STATS_FILE = config.PRIVATE / "mask-stats.json"

_lock = threading.RLock()

# ── 종류 ────────────────────────────────────────────────
KIND_LABEL = {
    "RRN": "주민번호",
    "CARD": "카드",
    "PHONE": "전화",
    "EMAIL": "이메일",
    "ACCOUNT": "계좌",
    "APIKEY": "키",
    "PATH": "경로",
    "ADDRESS": "주소",
    "PERSON": "인물",
    "ORG": "회사",
    "ID": "번호",
    "HOLD": "보류",
}
STAT_GROUP = {
    "RRN": "주민번호",
    "CARD": "계좌번호",
    "ACCOUNT": "계좌번호",
    "PHONE": "연락처",
    "EMAIL": "연락처",
    "ADDRESS": "연락처",
    "APIKEY": "API 키",
    "PATH": "경로",
    "PERSON": "이름",
    "ORG": "이름",
    "ID": "번호",
}
LETTER_KINDS = {"PERSON", "ORG"}
BLOCKING_KINDS = ("RRN", "CARD", "PHONE", "EMAIL", "ACCOUNT", "APIKEY")

HOLD_REASON_NAME = "사람 이름인지 회사 이름인지 애매해요"
HOLD_REASON_KEY = "코드 예시 안의 키 — 진짜 키인지 확인해 주세요"
HOLD_REASON_PLACE = "개인 위치 정보일 수 있어요"
HOLD_REASON_DEFAULT = "개인정보인지 확인이 필요해요"

# ── 정형 정보 패턴 ──────────────────────────────────────
RE_RRN = re.compile(r"(?<!\d)\d{6}-?[1-4]\d{6}(?!\d)")
RE_CARD = re.compile(r"(?<!\d)\d{4}-\d{4}-\d{4}-\d{4}(?!\d)")
RE_PHONE = re.compile(
    r"(?<!\d)(?:01[016789]-?\d{3,4}-?\d{4}|(?:02|0[3-6][1-5]|070)-\d{3,4}-\d{4})(?!\d)"
)
RE_EMAIL = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
RE_ACCOUNT = re.compile(r"(?<![\d-])\d{2,6}-\d{2,6}-\d{2,7}(?:-\d{1,3})?(?![\d-])")
BANK_CUES = ("계좌", "입금", "송금", "이체", "예금주", "은행", "뱅크", "농협",
             "새마을금고", "신협", "우체국")
RE_APIKEY = re.compile(
    r"\b(?:sk-[A-Za-z0-9_\-]{16,}"
    r"|sk_live_[A-Za-z0-9]{8,}"
    r"|ak_live_[A-Za-z0-9•*]{4,}"
    r"|AKIA[A-Z0-9]{16}"
    r"|gh[pousr]_[A-Za-z0-9]{20,}"
    r"|xox[abpr]-[A-Za-z0-9\-]{10,}"
    r"|AIza[A-Za-z0-9_\-]{30,}"
    r"|hf_[A-Za-z0-9]{20,})"
)
RE_APIKEY_ASSIGN = re.compile(
    r"(?:api[ _\-]?key|secret|token|password|비밀번호|토큰)\s*[:=]\s*[\"']?([^\s\"',]{8,})",
    re.I,
)
RE_PATH = re.compile(r"(?:[A-Za-z]:\\|/Users/|/home/|/working_dir/)[^\s\"'<>|)]*")
_SIDO = "서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주"
RE_ADDRESS = re.compile(
    rf"(?:{_SIDO})[가-힣]*\s[가-힣]+(?:시|군|구)\s[가-힣0-9]+(?:로|길|동)"
    r"\s?\d+(?:-\d+)?(?:번길\s?\d+)?"
)
RE_LOCKER = re.compile(r"\d+층\s?[A-Za-z가-힣]*회의실\s?옆\s?사물함\s?\d+번")

# ── 이름·회사 단서 ──────────────────────────────────────
SURNAMES = set(
    "김이박최정강조윤장임한오서신권황안송류전홍고문양손배백허유남심노하곽성차주우구민진나지엄채원천방공"
    "현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용예봉경사부가복태목형피두감음빈동"
    "온호범좌라승"
)
TITLES = ("님 씨 매니저 팀장 파트장 실장 본부장 과장 차장 부장 대리 주임 사원 선임 책임 수석 이사 "
          "상무 전무 대표 사장 교수 선생 연구원 위원 간사 담당 담당자 변호사 의사 기자").split()
JOSA = ("에게서 에게는 에게도 에게 께서는 께서 께 한테 은 는 이가 이는 이를 이 가 을 를 의 와 과 "
        "도 만 랑 이랑").split()
STOP_WORDS = set(
    ("우리 저희 고객 고객사 회사 팀원 여러 모든 관련 담당 해당 다른 이번 다음 지난 전체 본인 상대 외주 "
     "협력 검수 개발 운영 사내 외부 내부 프로젝트 규칙 회의 가상 시험 합성 신청 제출 보고 공유 결재 "
     "승인 배포 야간 전자").split()
)

_HANGUL = re.compile(r"[가-힣]")
_TITLE_ALT = "|".join(sorted(map(re.escape, TITLES), key=len, reverse=True))
_JOSA_ALT = "|".join(sorted(map(re.escape, JOSA), key=len, reverse=True))
RE_JOSA_CUE = re.compile(r"(?<![가-힣])([가-힣]{3})(?:에게서|에게|께서|께|한테)(?![가-힣])")
RE_ATTENDEE = re.compile(
    r"(?:참석자|참석|작성자|담당자|담당|수신|발신|보낸 사람|받는 사람)\s*[:：]([^\n.。]*)"
)
RE_ATTENDEE_SKIP = re.compile(r"\s?(?:검수팀|주식회사|회사|본부|부서|팀|사)(?![가-힣])")
RE_ORG_CUE = re.compile(r"(?<![가-힣A-Za-z])([가-힣]{2,4})\s?(?:쪽|측|검수팀|팀에서|사에서)")
_PSEUDONYM = re.compile(
    r"^(?:" + "|".join(map(re.escape, set(KIND_LABEL.values()) | {"정보"})) + r")_[A-Z0-9]+$"
)


def _is_hangul(ch):
    return bool(ch) and "가" <= ch <= "힣"


def name_ok(w):
    return 2 <= len(w) <= 4 and w[0] in SURNAMES and w not in STOP_WORDS and w[:2] not in STOP_WORDS


def _strip_josa(word):
    for cut in range(2, len(word)):
        if word[cut:] in JOSA:
            return word[:cut]
    return word


def name_pattern(real):
    """아는 실명을 낱말 경계로만 찾는 패턴.

    왼쪽에 한글이 없어야 하고, 한글로 끝나는 이름이면 오른쪽은 조사·호칭·
    한글 아닌 글자·글 끝이어야 한다. ("사고" 가 등록돼도 "사고방식" 은 안 가림)
    """
    pat = r"(?<![가-힣])" + re.escape(real)
    if real and _is_hangul(real[-1]):
        pat += rf"(?=(?:{_JOSA_ALT}|{_TITLE_ALT})|[^가-힣]|$)"
    return re.compile(pat)


_name_pattern = name_pattern


# ── 가명 대응표 ─────────────────────────────────────────
def _letters(n):
    s = ""
    n += 1
    while n > 0:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


class Mapping:
    def __init__(self):
        data = config.read_json(MAPPING_FILE, {})
        if not isinstance(data, dict):
            data = {}
        self.r2t = data.get("r2t") or {}
        self.t2r = data.get("t2r") or {}
        self.kind = data.get("kind") or {}
        self.counters = data.get("counters") or {}

    def save(self):
        config.write_json(MAPPING_FILE, {"r2t": self.r2t, "t2r": self.t2r,
                                         "kind": self.kind, "counters": self.counters})

    def token_for(self, real, kind):
        key = f"{kind}:{real}"
        if key in self.r2t:
            return self.r2t[key]
        if kind != "HOLD":
            for k, tok in self.r2t.items():
                k_kind, _, k_real = k.partition(":")
                if k_real == real and k_kind != "HOLD":
                    return tok
        n = self.counters.get(kind, 0)
        self.counters[kind] = n + 1
        tail = _letters(n) if kind in LETTER_KINDS else str(n + 1)
        tok = f"{KIND_LABEL.get(kind, '정보')}_{tail}"
        self.r2t[key] = tok
        self.t2r[tok] = real
        self.kind[tok] = kind
        return tok


# ── KoMask (선택) ───────────────────────────────────────
_komask = {"tried": False, "ok": False, "rule": None, "ner": None, "error": None}
KOMASK_KIND = {
    "RRN": "RRN", "FGN": "RRN",
    "PASSPORT": "ID", "DRIVER_LICENSE": "ID", "BIZ_NUM": "ID", "CORP_NUM": "ID",
    "VEHICLE_NO": "ID", "DOB": "ID", "EMP_STU_ID": "ID", "USER_ID": "ID", "IP_MAC": "ID",
    "CREDIT_CARD": "CARD", "BANK_ACCOUNT": "ACCOUNT",
    "PERSON": "PERSON", "PHONE": "PHONE", "EMAIL": "EMAIL", "ADDRESS": "ADDRESS", "ORG": "ORG",
}


def _try_komask():
    if _komask["tried"]:
        return
    _komask.update(tried=True, ok=False, rule=None, ner=None, error=None)
    root = config.load_settings().get("komask_path") or ""
    if not root or not os.path.isdir(root):
        _komask["error"] = "KoMask 경로가 설정되지 않음 (내장 규칙 사용)"
        return
    try:
        if root not in sys.path:
            sys.path.insert(0, root)
        from detectors.regex import scan_rule_based
        _komask["rule"] = scan_rule_based
        _komask["ok"] = True
    except Exception as e:
        _komask["error"] = f"KoMask를 불러오지 못함: {e}"[:200]
        _komask["ok"] = False
        return
    try:
        from detectors.ner import KoElectraONNXNER
        onnx = tok = None
        for dirpath, _, files in os.walk(os.path.join(root, "models")):
            for name in sorted(files):
                full = os.path.join(dirpath, name)
                low = full.lower()
                if onnx is None and name.lower().endswith(".onnx") and (
                        "ner" in name.lower() or "koelectra" in low):
                    onnx = full
                if tok is None and name == "tokenizer.json":
                    tok = full
        if onnx and tok:
            _komask["ner"] = KoElectraONNXNER(onnx, tok, num_threads=2)
    except Exception as e:
        _komask["error"] = f"KoMask NER 없이 규칙만 사용: {e}"[:200]


def komask_status():
    _try_komask()
    return {"connected": _komask["ok"], "ner": _komask["ner"] is not None,
            "error": _komask["error"]}


# ── 마스킹 모델 (backend/masking) ───────────────────────
# 이름·회사·주소처럼 형식이 없는 정보는 마스킹 모델이 찾는다. 정형 정보는 아래 규칙이 계속 찾는다.
# 모델이 없거나 꺼져 있거나 실패하면 규칙으로 계속 돌고, 그 사실을 상태에 그대로 적는다.
_model = None
_model_lock = threading.Lock()
MODEL_KIND = {
    "PERSON": "PERSON", "ORGANIZATION": "ORG",
    "STREET_ADDRESS": "ADDRESS", "POSTCODE": "ADDRESS",
    "PHONE": "PHONE", "EMAIL": "EMAIL",
    "BANK_ACCOUNT": "ACCOUNT", "CREDIT_CARD": "CARD", "CREDIT_CARD_CVV": "CARD",
    "NATIONAL_ID": "RRN", "SECRET": "APIKEY", "PASSWORD": "APIKEY",
}  # 나머지(여권·면허·계정 등)는 "번호"
_RE_TOKEN_IN_TEXT = re.compile(
    r"(?:" + "|".join(map(re.escape, set(KIND_LABEL.values()) | {"정보"})) + r")_[A-Z0-9]+(?![A-Za-z0-9])"
)


def reset_model():
    global _model
    with _model_lock:
        _model = None


def _try_model():
    global _model
    with _model_lock:
        if _model is not None:
            return _model
        state = {"ok": False, "masker": None, "tau_high": None, "type_ambiguity": 0.0, "error": None}
        try:
            from masking import MaskConfig, ModelMasker
            cfg = MaskConfig.from_env()
            if cfg.model_enabled:
                folder = config.load_settings().get("mask_model_path")
                if folder:
                    cfg = replace(cfg, model_dir=Path(folder).expanduser())
                state["masker"] = ModelMasker(cfg)
                th = config.read_json(cfg.onnx_dir / "thresholds.json", {})
                th = th if isinstance(th, dict) else {}
                state.update(ok=True, tau_high=th.get("tau_high"), type_ambiguity=th.get("type_ambiguity") or 0.0)
            else:
                state["error"] = "MASK_MODEL_ENABLED=0 (규칙만 사용)"
        except Exception as e:
            state["error"] = f"마스킹 모델을 불러오지 못함: {type(e).__name__}: {e}"[:200]
        _model = state
        return state


def model_status():
    model = _try_model()
    return {"connected": model["ok"], "error": model["error"]}


def engine_status():
    """화면용: 지금 이름을 찾는 엔진. 모델이 없으면 규칙만이라고 숨기지 않고 말한다."""
    mdl, km = model_status(), komask_status()
    name = "model" if mdl["connected"] else ("KoMask" if km["connected"] else "rules")
    label = {"model": "마스킹 모델", "KoMask": "KoMask", "rules": "로컬 규칙"}[name]
    error = None if name == "model" else (km["error"] if name == "KoMask" else (mdl["error"] or km["error"]))
    return {"engine": name, "label": label, "connected": name != "rules",
            "ner": name == "model" or km["ner"], "error": error}


def _model_findings(text, add, model):
    """모델 구간을 그대로 쓴다(모델이 조사 앞에서 끊는다). 개인정보 점수가 tau_high 아래이거나
    유형 확신도가 type_ambiguity 아래면(사람인지 회사인지 등) 보류함으로 보낸다."""
    tau_high, ambiguity = model["tau_high"], model["type_ambiguity"]
    # 글에 이미 들어 있는 가명(인물_A 등)은 모델이 다시 가리지 않게 한다
    protect = [m.span() for m in _RE_TOKEN_IN_TEXT.finditer(text)]
    for sp in model["masker"].detect(text):
        if any(sp.start < b and a < sp.end for a, b in protect):
            continue
        kind = MODEL_KIND.get(sp.label, "ID")
        unsure = tau_high is not None and sp.score < tau_high
        mixed = sp.type_share < ambiguity
        hold = unsure or mixed
        reason = ""
        if hold:
            reason = HOLD_REASON_NAME if kind in LETTER_KINDS else HOLD_REASON_DEFAULT
        add(sp.start, sp.end, kind, float(sp.score), hold=hold, reason=reason, engine="model")


def _komask_findings(text, add):
    try:
        for r in _komask["rule"](text) or []:
            et, s, e, conf = _komask_fields(r)
            kind = KOMASK_KIND.get(et)
            if kind:
                add(s, e, kind, conf, engine="komask")
        if _komask["ner"] is not None:
            for r in _komask["ner"].predict(text) or []:
                et, s, e, conf = _komask_fields(r)
                kind = KOMASK_KIND.get(et)
                if not kind:
                    continue
                e = s + len(_strip_josa(text[s:e]))
                hold = kind in LETTER_KINDS and conf < 0.75
                add(s, e, kind, conf, hold=hold,
                    reason=HOLD_REASON_NAME if hold else "", engine="komask")
    except Exception as e:
        _komask["error"] = f"KoMask 실행 오류, 내장 규칙으로 계속: {e}"[:200]


def _komask_fields(r):
    if isinstance(r, dict):
        return r.get("entity_type"), r.get("start"), r.get("end"), r.get("confidence", 0.9)
    return (getattr(r, "entity_type", None), getattr(r, "start", None),
            getattr(r, "end", None), getattr(r, "confidence", 0.9))


# ── 탐지 ────────────────────────────────────────────────
def _structured(text, add):
    for m in RE_RRN.finditer(text):
        add(m.start(), m.end(), "RRN")
    for m in RE_CARD.finditer(text):
        add(m.start(), m.end(), "CARD")
    for m in RE_PHONE.finditer(text):
        add(m.start(), m.end(), "PHONE")
    for m in RE_EMAIL.finditer(text):
        add(m.start(), m.end(), "EMAIL")
    for m in RE_ACCOUNT.finditer(text):
        before = text[max(0, m.start() - 20):m.start()]
        if any(c in before for c in BANK_CUES):
            add(m.start(), m.end(), "ACCOUNT")
    for m in RE_APIKEY.finditer(text):
        before = text[max(0, m.start() - 40):m.start()].lower()
        example = "••" in m.group(0) or "example" in before
        add(m.start(), m.end(), "APIKEY", 0.9, hold=example,
            reason=HOLD_REASON_KEY if example else "")
    for m in RE_APIKEY_ASSIGN.finditer(text):
        add(m.start(1), m.end(1), "APIKEY", 0.9)
    for m in RE_PATH.finditer(text):
        add(m.start(), m.end(), "PATH")
    for m in RE_ADDRESS.finditer(text):
        add(m.start(), m.end(), "ADDRESS")
    for m in RE_LOCKER.finditer(text):
        add(m.start(), m.end(), "ADDRESS", 0.5, hold=True, reason=HOLD_REASON_PLACE)


def _names(text, add):
    n = len(text)
    # 호칭 단서
    for i in range(n):
        if i > 0 and _is_hangul(text[i - 1]):
            continue
        for L in (2, 3, 4):
            w = text[i:i + L]
            if len(w) < L or not all(_is_hangul(c) for c in w):
                break
            j = i + L
            k = j + 1 if text[j:j + 1] == " " else j
            if not any(text.startswith(t, k) for t in TITLES):
                continue
            s = i
            if L == 4 and w[0] not in SURNAMES:
                w, s = w[1:], i + 1
            if not name_ok(w):
                continue
            if len(w) == 2 and text[s + 2:s + 3] not in (" ", "님", "씨", "매", "팀"):
                continue
            add(s, s + len(w), "PERSON", 0.9)
            break
    # 조사 단서
    for m in RE_JOSA_CUE.finditer(text):
        if name_ok(m.group(1)):
            add(m.start(1), m.end(1), "PERSON", 0.8)
    # 참석자 목록
    for m in RE_ATTENDEE.finditer(text):
        seg, base = m.group(1), m.start(1)
        for c in re.finditer(r"[가-힣]{2,4}", seg):
            if RE_ATTENDEE_SKIP.match(seg, c.end()):
                continue
            w = _strip_josa(c.group(0))
            if name_ok(w):
                add(base + c.start(), base + c.start() + len(w), "PERSON", 0.85)
    # 회사 단서
    for m in RE_ORG_CUE.finditer(text):
        if m.group(1) not in STOP_WORDS:
            add(m.start(1), m.end(1), "ORG", 0.58, hold=True, reason=HOLD_REASON_NAME)


def _known_names(text, add, mp):
    for key in list(mp.r2t):
        kind, _, real = key.partition(":")
        if len(real) < 2 or _PSEUDONYM.match(real):
            continue
        if kind in LETTER_KINDS:
            for m in name_pattern(real).finditer(text):
                add(m.start(), m.end(), kind, 0.95)
        elif kind == "HOLD":
            # 보류 실명은 원래처럼 부분 문자열로 다시 찾아 같은 보류 가명으로 가린다
            start = text.find(real)
            while start != -1:
                add(start, start + len(real), "ORG", 0.58, hold=True, reason=HOLD_REASON_NAME)
                start = text.find(real, start + 1)


def detect(text):
    text = text or ""
    rules = config.read_json(RULES_FILE, {})
    if not isinstance(rules, dict):
        rules = {}
    found = []

    def add(s, e, kind, conf=0.99, hold=False, reason="", engine="rules"):
        if s is None or e is None or e <= s:
            return
        real = text[s:e]
        if not real.strip():
            return
        found.append({"start": s, "end": e, "real": real, "kind": kind,
                      "confidence": conf, "hold": bool(hold), "reason": reason,
                      "engine": engine})

    # 마스킹 모델을 먼저 넣는다: 같은 자리를 규칙도 찾으면 모델 결과가 남는다
    model = _try_model()
    model_on = model["ok"]
    if model_on:
        try:
            _model_findings(text, add, model)
        except Exception as e:
            # 이 글은 규칙으로 계속 가린다. 오류 메시지에 원문이 섞일 수 있어 종류만 남긴다
            model["error"] = f"마스킹 모델 실행 오류, 규칙으로 계속: {type(e).__name__}"
            model_on = False
    _structured(text, add)
    if not model_on:
        # 이름·회사 추측 규칙은 마스킹 모델을 못 쓸 때만 쓴다
        _names(text, add)
    _try_komask()
    if _komask["ok"]:
        _komask_findings(text, add)
    with _lock:
        mp = Mapping()
    _known_names(text, add, mp)

    kept = []
    for f in found:
        r = rules.get(f["real"])
        if r == "keep":
            continue
        if r and r != "HOLD":
            f.update(kind=r, hold=False, confidence=1.0)
        kept.append(f)
    return _resolve_overlaps(kept)


def _resolve_overlaps(found):
    found = sorted(found, key=lambda f: (f["start"], -(f["end"] - f["start"]), f["hold"]))
    out = []
    for f in found:
        if out and f["start"] < out[-1]["end"]:
            prev = out[-1]
            if (f["end"] - f["start"]) > (prev["end"] - prev["start"]) and not f["hold"]:
                out[-1] = f
            continue
        out.append(f)
    return out


def _same_text_names(text, spans, known_before):
    """이번 글에서 처음 본 확정 이름을 같은 글의 다른 자리에서도 찾아 더한다."""
    extra = []
    names = {}
    for f in spans:
        if f["kind"] in LETTER_KINDS and not f["hold"] and len(f["real"]) >= 2:
            if f"{f['kind']}:{f['real']}" not in known_before:
                names.setdefault(f["real"], f["kind"])
    for real, kind in names.items():
        for m in name_pattern(real).finditer(text):
            s, e = m.start(), m.end()
            if any(s < g["end"] and g["start"] < e for g in spans + extra):
                continue
            extra.append({"start": s, "end": e, "real": real, "kind": kind,
                          "confidence": 0.95, "hold": False, "reason": "", "engine": "rules"})
    return sorted(spans + extra, key=lambda f: f["start"])


# ── 가리기·되돌리기 ─────────────────────────────────────
def mask(text, source="", context_label="", register_hold=True):
    text = text or ""
    with _lock:
        spans = detect(text)
        mp = Mapping()
        spans = _same_text_names(text, spans, set(mp.r2t))
        out, used, holds, pos = [], [], [], 0
        for f in spans:
            tok = mp.token_for(f["real"], "HOLD" if f["hold"] else f["kind"])
            out.append(text[pos:f["start"]])
            out.append(tok)
            pos = f["end"]
            used.append({"real": f["real"], "token": tok, "kind": f["kind"],
                         "hold": f["hold"], "start": f["start"], "end": f["end"]})
            if f["hold"] and register_hold:
                item = _add_hold(f, tok, text, source, context_label)
                if item is not None:
                    holds.append(item)
        out.append(text[pos:])
        mp.save()
        if used:
            _bump_stats([u["kind"] for u in used if not u["hold"]])
        return {"masked": "".join(out), "spans": used, "holds": holds}


def restore(text):
    if not text:
        return text
    with _lock:
        t2r = Mapping().t2r
    mapping = dict(sorted(t2r.items(), key=lambda kv: len(kv[0]), reverse=True))
    return restore_korean_josa(text, mapping)


def known_tokens():
    with _lock:
        return dict(Mapping().t2r)


def outbound_check(serialized):
    serialized = serialized or ""
    problems = []
    with _lock:
        if not verify_outbound_safe(serialized):
            problems.append("금지 패턴(시험 표식·주민번호·로컬 경로)")
        mp = Mapping()
        for key in mp.r2t:
            kind, _, real = key.partition(":")
            if len(real) < 2:
                continue
            if kind in LETTER_KINDS:
                hit = name_pattern(real).search(serialized) is not None
            else:
                hit = real in serialized
            if hit:
                problems.append("가리지 않은 실명·연락처")
                break
        for f in detect(serialized):
            if not f["hold"] and f["kind"] in BLOCKING_KINDS:
                problems.append(f"새로 탐지된 {KIND_LABEL[f['kind']]}")
                break
        _bump_stats([], rechecks=1, caught=1 if problems else 0)
    return {"ok": not problems, "problems": problems}


# ── 보류함 ──────────────────────────────────────────────
def _context(text, s, e):
    a, b = max(0, s - 30), min(len(text), e + 30)
    pre = "…" if a > 0 else ""
    ctx = pre + text[a:b] + ("…" if b < len(text) else "")
    return ctx, [len(pre) + (s - a), e - s]


def _add_hold(f, tok, text, source, ctx_label):
    with _lock:
        items = config.read_json(HOLD_FILE, [])
        if not isinstance(items, list):
            items = []
        if any(h.get("text") == f["real"] and h.get("status") == "open" for h in items):
            return None
        ctx, off = _context(text, f["start"], f["end"])
        probs = []
        if f.get("engine") == "komask" and f["kind"] in LETTER_KINDS:
            p = round(f["confidence"] * 100)
            other = "ORG" if f["kind"] == "PERSON" else "PERSON"
            probs = [{"label": KIND_LABEL[f["kind"]], "kind": f["kind"], "p": p},
                     {"label": KIND_LABEL[other], "kind": other, "p": 100 - p}]
        item = {
            "id": uuid.uuid4().hex[:8],
            "text": f["real"],
            "kind": f["kind"],
            "reason": f.get("reason") or HOLD_REASON_DEFAULT,
            "token": tok,
            "context": ctx,
            "context_offset": off,
            "source": source or "초안 검사",
            "source_label": ctx_label,
            "probs": probs,
            "created": time.time(),
            "status": "open",
        }
        items.insert(0, item)
        config.write_json(HOLD_FILE, items)
        return item


def holds(status="open"):
    items = config.read_json(HOLD_FILE, [])
    if not isinstance(items, list):
        return []
    if status == "all":
        return items
    return [h for h in items if h.get("status") == status]


def resolve_hold(hold_id, decision, remember=True):
    with _lock:
        items = config.read_json(HOLD_FILE, [])
        if not isinstance(items, list):
            items = []
        item = next((h for h in items if h.get("id") == hold_id), None)
        if item is None:
            raise KeyError(hold_id)
        if decision == "later":
            item["snoozed"] = time.time()
            config.write_json(HOLD_FILE, items)
            return item
        item["status"] = "resolved"
        item["decision"] = decision
        if decision in KIND_LABEL and decision != "HOLD":
            mp = Mapping()
            item["new_token"] = mp.token_for(item["text"], decision)
            mp.save()
        if remember:
            rules = config.read_json(RULES_FILE, {})
            if not isinstance(rules, dict):
                rules = {}
            rules[item["text"]] = decision
            config.write_json(RULES_FILE, rules)
        config.write_json(HOLD_FILE, items)
        return item


# ── 통계 ────────────────────────────────────────────────
def _today():
    return datetime.date.today().strftime("%Y-%m-%d")


def _bump_stats(kinds, rechecks=0, caught=0):
    with _lock:
        today = _today()
        st = config.read_json(STATS_FILE, {})
        if not isinstance(st, dict) or st.get("date") != today:
            st = {"date": today, "groups": {}, "rechecks": 0, "caught": 0}
        groups = st.setdefault("groups", {})
        for k in kinds:
            g = STAT_GROUP.get(k)
            if g:
                groups[g] = groups.get(g, 0) + 1
        st["rechecks"] = st.get("rechecks", 0) + rechecks
        st["caught"] = st.get("caught", 0) + caught
        config.write_json(STATS_FILE, st)


def stats():
    st = config.read_json(STATS_FILE, {})
    if isinstance(st, dict) and st.get("date") == _today():
        return st
    return {"groups": {}, "rechecks": 0, "caught": 0}
