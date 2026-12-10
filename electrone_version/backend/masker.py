"""보내기 직전 가리기·복원·보류함·내보내기 전 재검사.

흐름은 앱 > 검열 > Qwen 이다. 내 PC 안에서는 원문을 그대로 쓰고, Qwen·외부 AI로 나가는
글만 Outbound 로 가명(인물_A, 전화_1 …)으로 바꾼 뒤 outbound_check 로 한 번 더 본다.
탐지는 마스킹 모델(mask_model, ONNX) + 정형 규칙이고, 모델을 못 쓰면 규칙만 쓴다.
같은 실명은 어디서나 같은 가명을 쓴다.
"""
import datetime
import os
import re
import threading
import time
import uuid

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
PROB_LABEL = {"PERSON": "사람 이름", "ORG": "회사 이름", "ADDRESS": "주소", "PHONE": "전화번호",
              "EMAIL": "이메일", "ID": "번호", "APIKEY": "비밀값", "ACCOUNT": "계좌", "CARD": "카드",
              "RRN": "주민번호"}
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
          "상무 전무 대표 사장 교수 선생 연구원 위원 간사 담당 담당자 변호사 의사 기자 "
          "멘토 코치 강사 교사 원장 선배 후배 동기 학생 감독 작가 조교 리드 PM").split()
JOSA = ("에게서 에게는 에게도 에게 께서는 께서 께 한테 은 는 이가 이는 이를 이 가 을 를 의 와 과 "
        "도 만 랑 이랑").split()
STOP_WORDS = set(
    ("우리 저희 고객 고객사 회사 팀원 여러 모든 관련 담당 해당 다른 이번 다음 지난 전체 본인 상대 외주 "
     "협력 검수 개발 운영 사내 외부 내부 프로젝트 규칙 회의 가상 시험 합성 신청 제출 보고 공유 결재 "
     "승인 배포 야간 전자 이메일 연락처 전화 휴대폰 주소 이름 성명 관계 메일 번호 소속 직함 비고 "
     "구분 날짜 시간 장소 내용 제목 회사명 기관 학교 학과 전공 지원 현황 상태 결과").split()
)

_HANGUL = re.compile(r"[가-힣]")
_KIND_WORDS = set(KIND_LABEL.values()) | {"정보"}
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
    return (2 <= len(w) <= 4 and w[0] in SURNAMES and w not in STOP_WORDS
            and w[:2] not in STOP_WORDS and w not in _KIND_WORDS)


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
    pat = r"(?<![가-힣])" + re.escape(real) + r"(?!_[A-Z0-9])"   # 가명(인물_A) 안쪽은 건드리지 않는다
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
        data = _read_cached(MAPPING_FILE, {})
        if not isinstance(data, dict):
            data = {}
        self.r2t = dict(data.get("r2t") or {})
        self.t2r = dict(data.get("t2r") or {})
        self.kind = dict(data.get("kind") or {})
        self.counters = dict(data.get("counters") or {})
        self._n0 = len(self.r2t)

    def save(self):
        if len(self.r2t) == self._n0 and os.path.exists(MAPPING_FILE):
            return  # 새 가명이 없으면 쓰지 않는다
        config.write_json(MAPPING_FILE, {"r2t": self.r2t, "t2r": self.t2r,
                                         "kind": self.kind, "counters": self.counters})
        self._n0 = len(self.r2t)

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


# ── 마스킹 모델 (mask_model, ONNX) ─────────────────────
_NOT_NAMES_EN = {"RE", "FW", "FWD", "CC", "BCC", "TO", "AI", "PDF", "PM"}
MODEL_KIND = {
    "PERSON": "PERSON", "ORGANIZATION": "ORG", "PHONE": "PHONE", "EMAIL": "EMAIL",
    "STREET_ADDRESS": "ADDRESS", "POSTCODE": "ADDRESS", "BANK_ACCOUNT": "ACCOUNT",
    "CREDIT_CARD": "CARD", "CREDIT_CARD_CVV": "CARD", "NATIONAL_ID": "RRN",
    "SECRET": "APIKEY", "PASSWORD": "APIKEY",
    "USERNAME": "ID", "ACCOUNT_ID": "ID", "PASSPORT": "ID", "DRIVER_LICENSE": "ID",
    "VEHICLE_ID": "ID", "TAX_ID": "ID", "MEDICAL_ID": "ID", "LICENSE_NUMBER": "ID",
}
_model_boot = {"started": False}


_settings_cache = {"t": 0.0, "v": None}


def _model_settings():
    """설정 파일을 글마다 다시 읽지 않도록 2초 동안 기억한다."""
    now = time.time()
    if _settings_cache["v"] is None or now - _settings_cache["t"] > 2.0:
        s = config.load_settings()
        _settings_cache["v"] = (s.get("mask_model_dir") or "", s.get("mask_model_enabled", True),
                                int(s.get("mask_threads") or 4))
        _settings_cache["t"] = now
    return _settings_cache["v"]


# 파일을 바뀔 때만 다시 읽는다 (마스킹 규칙·가명표)
_file_cache = {}


def _read_cached(path, default):
    try:
        st = os.stat(path)
        sig = (st.st_mtime_ns, st.st_size)
    except OSError:
        return default
    hit = _file_cache.get(str(path))
    if hit and hit[0] == sig:
        return hit[1]
    data = config.read_json(path, default)
    _file_cache[str(path)] = (sig, data)
    return data


def load_model(background=True):
    """마스킹 모델을 불러온다. 설정에서 껐거나 실패하면 정형 규칙만 쓴다."""
    import maskmodel
    d, enabled, threads = _model_settings()
    _model_boot["started"] = True
    if not enabled or not d:
        return False
    if background:
        threading.Thread(target=maskmodel.load, args=(d, threads), daemon=True).start()
        return None
    return maskmodel.load(d, threads)


def engine_status():
    import maskmodel
    d, enabled, _ = _model_settings()
    st = maskmodel.status()
    if not enabled:
        err = "설정에서 마스킹 모델을 껐어요 (정형 규칙만 사용)"
    else:
        err = st.get("error")
    return {"model": bool(st.get("ok")) and enabled, "loading": bool(st.get("loading")),
            "engine": "마스킹 모델" if st.get("ok") and enabled else "로컬 규칙",
            "dir": d, "error": err, "load_ms": st.get("load_ms")}


# 예전 이름 (다른 모듈 호환)
def komask_status():
    st = engine_status()
    return {"connected": st["model"], "ner": st["model"], "error": st["error"]}


def _model_findings(text, add):
    import maskmodel
    if not maskmodel.available() or not _model_settings()[1]:
        return False
    try:
        for f in maskmodel.scan(text):
            kind = MODEL_KIND.get(f["label"])
            if not kind:
                continue
            s, e = f["start"], f["end"]
            if text[s:e].strip().upper() in _NOT_NAMES_EN:
                continue  # 메일 제목 머리말(RE: FW:) 같은 것
            if kind in LETTER_KINDS:
                e = s + len(_strip_josa(text[s:e]))
            reason = ""
            if f["hold"]:
                reason = HOLD_REASON_NAME if kind in LETTER_KINDS else HOLD_REASON_DEFAULT
            add(s, e, kind, f["score"], hold=f["hold"], reason=reason, engine="model",
                probs=f.get("probs"))
    except Exception as e:  # 원문이 섞일 수 있어 종류만 남긴다
        import maskmodel as mm
        mm._state["error"] = f"모델 추론 오류({type(e).__name__}) · 규칙으로 계속"
        return False
    return True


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
    # 표·명단 줄: 연락처가 있는 줄에서 칸 하나를 통째로 차지한 이름
    for line in re.finditer(r"[^\n]+", text):
        seg = line.group(0)
        if not (RE_PHONE.search(seg) or RE_EMAIL.search(seg)):
            continue
        if sum(seg.count(ch) for ch in ",\t|") < 2:
            continue
        for c in re.finditer(r"(?:^|(?<=[,\t|]))\s*([가-힣]{2,4})\s*(?=[,\t|]|$)", seg):
            w = c.group(1)
            if name_ok(w) and len(w) >= 3:
                add(line.start() + c.start(1), line.start() + c.end(1), "PERSON", 0.8)
    # 회사 단서
    for m in RE_ORG_CUE.finditer(text):
        if m.group(1) not in STOP_WORDS:
            add(m.start(1), m.end(1), "ORG", 0.58, hold=True, reason=HOLD_REASON_NAME)


_known_cache = {"key": None, "names": None, "holds": None, "kind": {}}


def _known_regex(mp):
    """가명표의 실명들을 정규식 하나로 묶는다. 가명표가 바뀔 때만 다시 만든다."""
    key = (len(mp.r2t), next(reversed(mp.r2t), None) if mp.r2t else None)
    if _known_cache["key"] == key:
        return _known_cache
    names, holds, kinds = [], [], {}
    for k in mp.r2t:
        kind, _, real = k.partition(":")
        if len(real) < 2 or _PSEUDONYM.match(real):
            continue
        if kind in LETTER_KINDS:
            names.append(real)
            kinds.setdefault(real, kind)
        elif kind == "HOLD":
            holds.append(real)
    tail = rf"(?=(?:{_JOSA_ALT}|{_TITLE_ALT})|[^가-힣]|$)"

    def alt(words):
        return "|".join(re.escape(w) for w in sorted(set(words), key=len, reverse=True))
    _known_cache.update(
        key=key, kind=kinds,
        names=re.compile(rf"(?<![가-힣])(?:{alt(names)})(?!_[A-Z0-9]){tail}") if names else None,
        holds=re.compile(alt(holds)) if holds else None)
    return _known_cache


def _known_names(text, add, mp):
    kc = _known_regex(mp)
    if kc["names"] is not None:
        for m in kc["names"].finditer(text):
            add(m.start(), m.end(), kc["kind"].get(m.group(0), "PERSON"), 0.95)
    if kc["holds"] is not None:
        # 보류 실명은 부분 문자열로 다시 찾아 같은 보류 가명으로 가린다
        for m in kc["holds"].finditer(text):
            add(m.start(), m.end(), "ORG", 0.58, hold=True, reason=HOLD_REASON_NAME)


def detect(text, use_model=True):
    text = text or ""
    rules = _read_cached(RULES_FILE, {})
    if not isinstance(rules, dict):
        rules = {}
    found = []

    def add(s, e, kind, conf=0.99, hold=False, reason="", engine="rules", probs=None):
        if s is None or e is None or e <= s:
            return
        real = text[s:e]
        if not real.strip():
            return
        found.append({"start": s, "end": e, "real": real, "kind": kind,
                      "confidence": conf, "hold": bool(hold), "reason": reason,
                      "engine": engine, "probs": probs})

    _structured(text, add)
    import maskmodel
    model_on = use_model and maskmodel.available() and _model_settings()[1]
    if not (model_on and _model_findings(text, add)):
        # 이름·회사 추측 규칙은 마스킹 모델을 못 쓸 때만 쓴다 (모델이 더 정확하고 빠르다)
        _names(text, add)
    _known_names(text, add, Mapping())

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
def mask(text, source="", context_label="", register_hold=True, count_stats=True):
    text = text or ""
    spans = detect(text)          # 모델 추론은 잠금 밖에서 (다른 요청을 막지 않게)
    with _lock:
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
        if used and count_stats:
            _bump_stats([u["kind"] for u in used if not u["hold"]])
        return {"masked": "".join(out), "spans": used, "holds": holds}


# ── 보내기 직전 가리기 (앱 > 검열 > Qwen) ──────────────
class Outbound:
    """한 번의 외부 전송에 쓰는 가리기 묶음.

    여러 조각(초안·근거·질문)을 같은 가명표로 가리고, 이번 전송에서 바꾼 쌍을 모은다.
    내 PC 안의 저장·색인·검색에는 쓰지 않는다. 외부로 나가는 글에만 쓴다.
    """

    def __init__(self, source="외부 전송", context_label=""):
        self.source = source
        self.context_label = context_label
        self.spans = []
        self.holds = []
        self.ms = 0

    def __call__(self, text, label=None):
        if not text:
            return text
        t0 = time.time()
        m = mask(text, source=self.source, context_label=label or self.context_label)
        self.ms += int((time.time() - t0) * 1000)
        for sp in m["spans"]:
            if not any(x["token"] == sp["token"] for x in self.spans):
                self.spans.append(sp)
        self.holds.extend(m["holds"])
        return m["masked"]

    def pairs(self, limit=None):
        """이번 전송에서 바꾼 쌍. 기본은 전부(초안의 쌍이 근거 조각 쌍 뒤로 밀려 잘리지 않게)."""
        out = [{"token": s["token"], "real": s["real"], "kind": s["kind"], "hold": s["hold"]}
               for s in self.spans]
        return out[:limit] if limit else out

    def summary(self):
        groups = {}
        for s in self.spans:
            g = STAT_GROUP.get(s["kind"], "기타") if not s["hold"] else "보류"
            groups[g] = groups.get(g, 0) + 1
        return {"count": len(self.spans), "groups": groups, "holds": len(self.holds),
                "ms": self.ms}


def preview_mask(text):
    """화면 미리보기용 가명 글. 가명표는 쓰지만 보류함·통계는 건드리지 않는다."""
    return mask(text, register_hold=False, count_stats=False)


def learn(text, use_model=True):
    """원문에서 찾은 확정 이름·연락처를 가명표에 미리 올려 둔다(글은 바꾸지 않는다).

    나중에 단서 없이 같은 이름이 외부로 나가려 할 때도 같은 가명으로 가리고,
    보내기 전 검사가 '가리지 않은 실명'을 잡을 수 있게 한다. 내 PC 안에만 저장한다.
    """
    spans = detect(text or "", use_model=use_model)
    with _lock:
        mp = Mapping()
        n0 = len(mp.r2t)
        for f in spans:
            if not f["hold"]:
                mp.token_for(f["real"], f["kind"])
        if len(mp.r2t) != n0:
            mp.save()
    return spans


def pii_count(text):
    """원문에서 보내기 직전에 가릴 정보 수 (확정, 보류)."""
    spans = detect(text or "")
    return sum(1 for f in spans if not f["hold"]), sum(1 for f in spans if f["hold"])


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
        kc = _known_regex(mp)
        hit = kc["names"] is not None and kc["names"].search(serialized) is not None
        if not hit:
            for key in mp.r2t:
                kind, _, real = key.partition(":")
                if len(real) >= 2 and kind not in LETTER_KINDS and real in serialized:
                    hit = True
                    break
        if hit:
            problems.append("가리지 않은 실명·연락처")
        for f in detect(serialized, use_model=False):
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
        if f.get("engine") == "model" and f.get("probs"):
            for ent, pv in sorted(f["probs"].items(), key=lambda kv: -kv[1])[:3]:
                k = MODEL_KIND.get(ent)
                if k and pv >= 0.01:
                    probs.append({"label": PROB_LABEL.get(k, KIND_LABEL.get(k, k)), "kind": k,
                                  "p": round(pv * 100)})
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
