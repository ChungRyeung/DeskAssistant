"""2층 볼트: latest(최신판, 검색 공간)와 history(예전 판·변경 이력).

파일 하나를 글자로 뽑고(extract), 같은 문서의 다른 판끼리 묶어 저장한다.
내 PC 안에만 있으므로 원문 그대로 저장·색인한다(앱 > 검열 > Qwen). 가리기는
외부로 나가는 순간에만 한다. 판마다 "보내기 직전에 가릴 정보 수"만 세어 둔다.
원본 파일은 고치지 않는다. 색인 갱신은 on_change 콜백으로만 알린다.
"""
import datetime
import difflib
import hashlib
import math
import os
import re
import shutil
import threading
import time
from pathlib import Path

import config
import extract
import masker
from corpus import coverage, ngrams_2, parse_markdown_text  # noqa: F401

HISTORY_FILE = config.HISTORY / "history.json"
CATALOG = config.PRIVATE / "docs.json"
ACTIVITY = config.PRIVATE / "activity.json"
CHATS = config.LATEST / "chats"
DONE_DIR_NAME = "정리됨"

_lock = threading.RLock()
_listeners = []
_seen = {}

HEADER_PREFIXES = ("문서 ID:", "버전:", "시행일:", "상태:", "근거 ID:")
TITLE_GUESS_FMTS = {"Word", "한글", "PDF", "텍스트"}


# ── JSON·활동 ───────────────────────────────────────────
# 카탈로그·이력은 파일이 바뀔 때만 다시 읽는다 (문서가 많으면 읽기만으로 화면이 버벅인다)
_jcache = {}


def _read_cached(path, default):
    try:
        st = os.stat(path)
        sig = (st.st_mtime_ns, st.st_size)
    except OSError:
        return default
    hit = _jcache.get(str(path))
    if hit and hit[0] == sig:
        return hit[1]
    data = config.read_json(path, default)
    _jcache[str(path)] = (sig, data)
    return data


def _write_cached(path, data):
    config.write_json(path, data)
    try:
        st = os.stat(path)
        _jcache[str(path)] = ((st.st_mtime_ns, st.st_size), data)
    except OSError:
        _jcache.pop(str(path), None)


def catalog():
    cat = _read_cached(CATALOG, {})
    return cat if isinstance(cat, dict) else {}


def history_db():
    db = _read_cached(HISTORY_FILE, {})
    return db if isinstance(db, dict) else {}


def _save_catalog(cat):
    _write_cached(CATALOG, cat)


def log_activity(kind, text, **extra):
    items = config.read_json(ACTIVITY, [])
    if not isinstance(items, list):
        items = []
    items.insert(0, {"t": time.time(), "kind": kind, "text": text, **extra})
    config.write_json(ACTIVITY, items[:200])


# ── 이름 정규화·같은 문서 찾기 ─────────────────────────
_JUNK_TAIL = re.compile(r"\s-\s?복사본", re.I)
_JUNK_PAREN = re.compile(r"\(\d+\)")
_JUNK_DATE = re.compile(r"\d{4}[-_.]?\d{2}[-_.]?\d{2}")
_JUNK_LONGNUM = re.compile(r"\d{6,8}")
_JUNK_VERSION = re.compile(r"v\d+(?:\.\d+)?", re.I)
_JUNK_WORDS = re.compile(r"재수정|수정본|수정|복사본|사본|최종|진짜|final|완료|확정|new|copy", re.I)
_SEPS = re.compile(r"[_\-\s.()\[\]]+")


def _stem(name):
    base = (name or "").rsplit("/", 1)[-1]
    return os.path.splitext(base)[0].lower()


def _squash(s):
    return _SEPS.sub(" ", s).strip()


def norm_name(name):
    s = _stem(name)
    for rx in (_JUNK_TAIL, _JUNK_PAREN, _JUNK_DATE, _JUNK_LONGNUM, _JUNK_VERSION, _JUNK_WORDS):
        s = rx.sub(" ", s)
    return _squash(s)


def _only_dates_removed(name):
    """정규화로 지운 부분이 날짜뿐인지 (같은 이름의 다른 회의록을 가리기 위함)."""
    s = _stem(name)
    full = norm_name(name)
    return _squash(s) != full and _squash(_JUNK_DATE.sub(" ", s)) == full


def slugify(title, doc_id):
    parts = [p for p in re.findall(r"[a-z0-9]+", (title or "").lower())
             if not p.isdigit() and not re.fullmatch(r"v\d+", p)]
    base = "-".join(parts)[:40]
    tail = re.sub(r"[^a-z0-9]+", "-", (doc_id or "").lower()).strip("-")
    if base and tail.startswith("doc-pol"):
        return f"{base}-{tail}"
    return base or tail


def jaccard(a, b):
    A, B = ngrams_2(a), ngrams_2(b)
    return len(A & B) / max(1, len(A | B))


def _find_family(cat, title, name, text, kind):
    key, tkey = norm_name(name), norm_name(title)
    sample = (text or "")[:3000]
    best, best_score = None, -1.0
    for doc_id, d in cat.items():
        if d.get("kind") != kind or kind == "rule":
            continue
        names = {d.get("norm")} | set(d.get("aliases_norm") or [])
        name_hit = bool(key) and key in names
        title_hit = bool(tkey) and tkey == d.get("norm_title")
        if name_hit or title_hit:
            # 날짜만 다른 같은 이름이고 내용이 다르면 같은 문서로 묶지 않는다
            dated = (name_hit and _only_dates_removed(name)) or \
                    (not name_hit and _only_dates_removed(title))
            if not (dated and jaccard(sample, d.get("plain_sample") or "") < 0.55):
                return doc_id
        sim = jaccard(sample, d.get("plain_sample") or "")
        tsim = jaccard(tkey, d.get("norm_title") or "") if tkey else 0.0
        score = 0.7 * sim + 0.3 * tsim
        if sim >= 0.55 and tsim >= 0.4 and score > best_score:
            best, best_score = doc_id, score
    return best


def _new_doc_id(kind, cat=None):
    cat = catalog() if cat is None else cat
    prefix = {"rule": "RULE", "chat": "CHAT"}.get(kind, "DOC")
    n = 1 + sum(1 for k in cat if k.startswith(prefix + "-"))
    while f"{prefix}-{n:04d}" in cat:
        n += 1
    return f"{prefix}-{n:04d}"


# ── 본문 조각 ───────────────────────────────────────────
RE_HEADING = re.compile(r"^#{1,6}[ \t]+(.*)$")
RE_LIST = re.compile(r"^[ \t]*(?:[-·•*]|\d+[.)])[ \t]+")
RE_REASON = re.compile(
    r"^[ \t]*(?:(?:[-·•*]|\d+[.)])[ \t]+)?"
    r"(?:변경\s*이유|변경\s*사유|바꾼\s*이유|이유|사유|왜)\s*[:：]\s*(\S.*)$"
)
RE_META = re.compile(r"^[ \t]*(?:작성일|날짜|회의일|시행일|안내일)\s*[:：]")


def split_chunks(body):
    out = []
    section = None
    text = (body or "").strip()
    if not text:
        return out
    for block in re.split(r"\n\s*\n", text):
        lines = [ln.rstrip() for ln in block.split("\n") if ln.strip()]
        if not lines:
            continue
        heads = [RE_HEADING.match(ln) for ln in lines]
        if all(heads):
            section = heads[-1].group(1).strip()
            continue
        if heads[0]:
            section = heads[0].group(1).strip()
            lines = lines[1:]
        lines = [ln for ln in lines if not RE_REASON.match(ln) and not RE_META.match(ln)]
        if not lines:
            continue
        n_list = sum(1 for ln in lines if RE_LIST.match(ln))
        if len(lines) >= 2 and n_list >= len(lines) - 1:
            for ln in lines:
                t = RE_LIST.sub("", ln).strip()
                if t:
                    out.append({"text": t, "section": section})
        else:
            t = " ".join(RE_LIST.sub("", ln).strip() for ln in lines).strip()
            if t:
                out.append({"text": t, "section": section})
    return out


def _first_reason(body):
    for ln in (body or "").split("\n"):
        m = RE_REASON.match(ln)
        if m:
            return m.group(1).strip()
    return None


# ── 날짜 ────────────────────────────────────────────────
RE_DATE_LINE = re.compile(r"(?:시행일|날짜|작성일|발령일|회의일)\s*[:：]\s*(\d{4}-\d{2}-\d{2})")
RE_DATE_ANY = re.compile(r"(20\d{2})[-./년]\s*(\d{1,2})[-./월]\s*(\d{1,2})")


def _doc_date(text, header_date, mtime):
    if header_date:
        return str(header_date)[:10]
    m = RE_DATE_LINE.search(text or "")
    if m:
        return m.group(1)
    m = RE_DATE_ANY.search((text or "")[:400])
    if m:
        try:
            return datetime.date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
        except ValueError:
            pass
    ts = mtime if mtime is not None else time.time()
    return datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d")


# ── 파일 형식 ───────────────────────────────────────────
def _header_doc(title, doc_id, version, date, status, evid, body):
    lines = [f"# {title}", "", f"문서 ID: {doc_id}", f"버전: v{version}",
             f"시행일: {date}", f"상태: {status}"]
    if evid:
        lines.append(f"근거 ID: {evid}")
    lines.append("")
    return "\n".join(lines) + "\n" + (body or "").strip() + "\n"


def _write_with_lines(path, text, chunks):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    file_lines = text.split("\n")
    for c in chunks:
        needle = c["text"][:24]
        c["line"] = next((i for i, ln in enumerate(file_lines, 1) if needle and needle in ln), None)


def _v_hint(version_value):
    digits = re.sub(r"\D", "", version_value or "")
    return int(digits) if digits else 0


# ── 변경 이력 ───────────────────────────────────────────
def _hist_id(doc_id, a, b, k):
    m = re.fullmatch(r"DOC-POL-(\d+)", doc_id or "")
    base = f"HIST-{m.group(1)}-V{a}toV{b}" if m else f"HIST-{doc_id}-V{a}toV{b}"
    return base if k == 0 else f"{base}-{k + 1}"


def _pair_lines(olds, news, all_lines):
    """바뀐 구간 안의 옛 줄과 새 줄을 짝짓는다.

    한쪽이 비었거나 1줄 ↔ 1줄이면 위치 순서. 아니면 2-gram 을 두 판 전체에서
    흔한 정도로 가중한 닮음 + 같은 위치 가산(최대 0.15)으로, 순서를 지키는
    정렬로 짝짓는다. 짝 사이에 남은 줄은 새로 생김·지워짐.
    """
    if not olds or not news or (len(olds) == 1 and len(news) == 1):
        pairs = []
        for k in range(max(len(olds), len(news))):
            pairs.append((olds[k] if k < len(olds) else None,
                          news[k] if k < len(news) else None))
        return pairs

    grams = [ngrams_2(t) for t in all_lines]
    df = {}
    for g in grams:
        for x in g:
            df[x] = df.get(x, 0) + 1
    n_lines = len(all_lines)

    def w(x):
        return math.log((n_lines + 1) / (df.get(x, 0) + 0.5))

    def sim(a, b):
        A, B = ngrams_2(a), ngrams_2(b)
        union = sum(w(x) for x in A | B)
        return sum(w(x) for x in A & B) / union if union > 0 else 0.0

    no, nn = len(olds), len(news)
    S = [[sim(olds[i], news[j]) + 0.15 * max(0.0, 1 - 0.5 * abs(i - j))
          for j in range(nn)] for i in range(no)]
    # 순서를 지키는 최대 합 정렬
    D = [[0.0] * (nn + 1) for _ in range(no + 1)]
    for i in range(no - 1, -1, -1):
        for j in range(nn - 1, -1, -1):
            take = S[i][j] + D[i + 1][j + 1] if S[i][j] > 0 else float("-inf")
            D[i][j] = max(take, D[i + 1][j], D[i][j + 1])
    pairs, i, j = [], 0, 0
    while i < no and j < nn:
        if S[i][j] > 0 and abs(D[i][j] - (S[i][j] + D[i + 1][j + 1])) < 1e-12:
            pairs.append((olds[i], news[j]))
            i += 1
            j += 1
        elif D[i][j] == D[i + 1][j]:
            pairs.append((olds[i], None))
            i += 1
        else:
            pairs.append((None, news[j]))
            j += 1
    pairs += [(olds[k], None) for k in range(i, no)]
    pairs += [(None, news[k]) for k in range(j, nn)]
    return pairs


def _diff_entries(d, old, new):
    a = [c["text"] for c in split_chunks(old.get("body"))]
    b = [c["text"] for c in split_chunks(new.get("body"))]
    reason = _first_reason(new.get("body"))
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    entries = []
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == "equal":
            continue
        for prev, cur in _pair_lines(a[i1:i2], b[j1:j2], a + b):
            change = "UPDATE" if prev is not None and cur is not None else (
                "DELETE" if prev is not None else "CREATE")
            entries.append({
                "history_id": _hist_id(d["doc_id"], old["v"], new["v"], len(entries)),
                "doc_id": d["doc_id"],
                "title": d.get("title"),
                "previous_version": f"v{old['v']}",
                "current_version": f"v{new['v']}",
                "previous_rule": prev or "",
                "new_rule": cur or "",
                "change": change,
                "reason": reason,
                "effective_date": new.get("date"),
                "previous_date": old.get("date"),
                "source_ref": f"{d.get('slug')}.md (v{new['v']})",
            })
    return entries


# ── 가족 다시 만들기 ────────────────────────────────────
def _folder(kind):
    if kind == "rule":
        return config.RULES
    if kind == "chat":
        return CHATS
    return config.LATEST


def _rebuild_family(d, cat=None):
    vs = sorted(d["versions"], key=lambda v: (v.get("v_hint", 0), v.get("date") or "",
                                              v.get("added", 0)))
    for i, v in enumerate(vs, 1):
        v["v"] = i
    d["versions"] = vs
    d["version"] = len(vs)
    doc_id = d["doc_id"]
    if not d.get("slug"):
        slug = slugify(norm_name(d.get("norm") or ""), doc_id)
        others = catalog() if cat is None else cat
        if any(k != doc_id and o.get("slug") == slug for k, o in others.items()):
            tail = re.sub(r"[^a-z0-9]+", "-", doc_id.lower()).strip("-")
            slug = f"{slug}-{tail}" if slug != tail else slug
        d["slug"] = slug
    folder = _folder(d.get("kind"))

    L = vs[-1]
    chunks = split_chunks(L.get("body"))
    single_ev = L.get("evid") if len(chunks) == 1 else None
    text = _header_doc(d["title"], doc_id, L["v"], L.get("date"), "최신",
                       single_ev or f"{doc_id}#C01", L.get("body"))
    path = folder / f"{d['slug']}.md"
    _write_with_lines(path, text, chunks)
    for i, c in enumerate(chunks, 1):
        c["i"] = i
        c["evidence_id"] = single_ev if single_ev else f"{doc_id}#P{i}"
    d["chunks"] = chunks
    d["latest_file"] = str(path)
    d["updated"] = L.get("date")
    L["file"] = str(path)

    entries = []
    for k, P in enumerate(vs[:-1]):
        hp = config.HISTORY / f"{d['slug']}_v{P['v']}.md"
        hp.write_text(_header_doc(d["title"], doc_id, P["v"], P.get("date"),
                                  "구버전 (검색 제외)", None, P.get("body")),
                      encoding="utf-8", newline="\n")
        P["file"] = str(hp)
        entries += _diff_entries(d, P, vs[k + 1])
    db = history_db()
    if entries:
        db[doc_id] = entries
    else:
        db.pop(doc_id, None)
    _write_cached(HISTORY_FILE, db)


# ── 넣기 ────────────────────────────────────────────────
def _sha(text):
    return hashlib.sha256(re.sub(r"\s+", " ", text).encode("utf-8")).hexdigest()


def _strip_header_lines(raw):
    return "\n".join(ln for ln in raw.split("\n")
                     if not ln.strip().startswith(HEADER_PREFIXES))


def ingest_file(path, original=None, quiet=False):
    p = Path(path)
    original = original or str(p.resolve())
    name = p.name
    try:
        ex = extract.extract(p)
    except extract.Unsupported as e:
        if not quiet:
            log_activity("skip", f"{name}: {e}")
        return {"status": "unsupported", "file": name, "message": str(e)}
    raw = ex["text"]
    if not raw.strip():
        return {"status": "empty", "file": name, "message": "글자를 찾지 못했어요"}
    if quiet and len(raw) > 200_000:
        # 폴더 동기화로 들어온 아주 긴 글(로그·덤프)은 넣지 않는다. 직접 넣으면 받는다.
        return {"status": "unsupported", "file": name, "message": "너무 길어서 건너뛰었어요"}

    with _lock:
        cat = catalog()
        sha = _sha(raw)
        for doc_id, d in cat.items():
            for v in d.get("versions") or []:
                if v.get("sha") != sha:
                    continue
                aliases = v.setdefault("aliases", [])
                changed = False
                old = v.get("original")
                if old and old != original and not os.path.exists(old):
                    # 원본이 옮겨졌으면 새 경로를 원본으로, 옛 경로는 별칭으로
                    if original in aliases:
                        aliases.remove(original)
                    if old not in aliases:
                        aliases.append(old)
                    v["original"] = original
                    changed = True
                elif original not in aliases and original != old:
                    aliases.append(original)
                    changed = True
                if changed:
                    d.setdefault("aliases_norm", []).append(norm_name(name))
                    _save_catalog(cat)
                    log_activity("merge", f"{name} → {d.get('title')} v{v.get('v')} 동일본 합침",
                                 doc_id=doc_id)
                return {"status": "duplicate", "doc_id": doc_id, "version": v.get("v"),
                        "title": d.get("title")}

        header = None
        if re.search(r"(?m)^문서 ID:", raw):
            try:
                header = parse_markdown_text(raw, name)
            except ValueError:
                header = None
        meta = header["metadata"] if header else {}
        title = meta.get("title") or ex["title"]
        body_src = _strip_header_lines(raw) if header else raw
        first, _, rest = body_src.partition("\n")
        if first.startswith("# "):
            body_src = rest
        body_src = body_src.strip()
        if not header and not raw.lstrip().startswith("#") and ex["fmt"] in TITLE_GUESS_FMTS:
            first, _, rest = body_src.partition("\n")
            first = first.strip()
            if 1 <= len(first) <= 40 and first[-1] not in ".!?:：" and rest.strip():
                title, body_src = first, rest.strip()

        try:
            mtime = p.stat().st_mtime
        except OSError:
            mtime = None
        date = _doc_date(raw, meta.get("effective_date"), mtime)
        doc_id = (meta.get("policy_doc_id")
                  or _find_family(cat, title, name, raw, ex["kind"])
                  or _new_doc_id(ex["kind"], cat))
        # 넣을 때는 빠른 규칙으로만 센다. 마스킹 모델로 다시 세기·조각 미리 훑기는 뒤에서 한다(prewarm)
        spans = masker.learn(body_src + "\n" + title, use_model=False)
        pii = sum(1 for f in spans if not f["hold"])
        pii_hold = len(spans) - pii
        ver = {
            "sha": sha, "date": date, "original": original, "aliases": [],
            "masked_count": pii, "holds": pii_hold, "plain": True,
            "pii_engine": "로컬 규칙",
            "body": body_src, "added": time.time(), "fmt": ex["fmt"],
            "evid": meta.get("evidence_id"), "v_hint": _v_hint(meta.get("version_id")),
        }
        d = cat.get(doc_id) or {
            "doc_id": doc_id, "title": title, "kind": ex["kind"], "versions": [],
            "norm": norm_name(name), "norm_title": norm_name(title),
            "aliases_norm": [], "created": time.time(),
        }
        d["versions"].append(ver)
        d.setdefault("aliases_norm", []).append(norm_name(name))
        d["plain_sample"] = raw[:3000]
        cat[doc_id] = d
        _rebuild_family(d, cat)
        _save_catalog(cat)
        is_latest = d["versions"][-1]["sha"] == sha
        prewarm([doc_id])
        if not quiet:
            tail = "최신" if is_latest else "(예전 판 → 이력)"
            log_activity("ingest", f"{name} → {d['title']} v{ver['v']} {tail}", doc_id=doc_id)
    _notify()
    return {"status": "ok", "doc_id": doc_id, "version": ver["v"], "latest": is_latest,
            "title": d["title"], "masked": ver["masked_count"], "holds": ver["holds"],
            "slug": d["slug"]}


def add_rule(text):
    text = (text or "").strip()
    if not text:
        raise ValueError("규칙이 비어 있어요")
    now = datetime.datetime.now()
    mmdd, ymd, ymd8 = now.strftime("%m%d"), now.strftime("%Y-%m-%d"), now.strftime("%Y%m%d")
    n = 1 + len(list(config.RULES.glob(f"rule_{mmdd}_*.md")))
    nn = f"{n:02d}"
    title = "한 줄 규칙 · " + text[:22] + ("…" if len(text) > 22 else "")
    tmp = config.PRIVATE / "tmp_rule"
    tmp.mkdir(parents=True, exist_ok=True)
    (tmp / f"rule_{mmdd}_{nn}.md").write_text(f"# {title}\n\n날짜: {ymd}\n\n{text}\n",
                                              encoding="utf-8")
    with _lock:
        cat = catalog()
        doc_id = f"RULE-{ymd8}-{nn}"
        sp = masker.learn(text, use_model=False)
        pii, pii_hold = sum(1 for f in sp if not f["hold"]), sum(1 for f in sp if f["hold"])
        ver = {
            "sha": hashlib.sha256(text.encode("utf-8")).hexdigest(), "date": ymd,
            "original": None, "aliases": [], "masked_count": pii, "plain": True,
            "holds": pii_hold, "body": text, "added": time.time(),
            "fmt": "규칙", "evid": f"{doc_id}#C01", "v_hint": 0,
        }
        d = {
            "doc_id": doc_id, "title": title,
            "kind": "rule", "norm": f"rule {n}", "norm_title": "", "aliases_norm": [],
            "created": time.time(), "slug": f"rule_{mmdd}_{nn}", "versions": [ver],
        }
        cat[doc_id] = d
        _rebuild_family(d, cat)
        ver["original"] = d["latest_file"]
        prewarm([doc_id])
        _save_catalog(cat)
        log_activity("rule", f"한 줄 규칙 저장: {text[:40]}", doc_id=doc_id)
    shutil.rmtree(tmp, ignore_errors=True)
    _notify()
    return {"doc_id": doc_id, "file": d["latest_file"], "text": text,
            "saved_at": time.time()}


# ── 문서 빼기 (연결을 끊은 폴더에서 넣은 것) ─────────────
def _under_any(path, roots):
    p = os.path.normcase(os.path.abspath(path or ""))
    for r in roots:
        r = os.path.normcase(os.path.abspath(r)).rstrip("\\/")
        if p == r or p.startswith(r + os.sep):
            return True
    return False


def _ours(path):
    """앱 데이터 폴더(볼트) 안의 사본인가. 그 밖의 파일(사용자 원본)은 절대 지우지 않는다."""
    return _under_any(path, [str(config.DATA_DIR)])


def remove_docs_from(roots, keep_roots=()):
    """원본이 roots 아래에만 있는 문서를 볼트에서 뺀다. 원본 파일은 건드리지 않는다. 뺀 문서 수."""
    removed = 0
    with _lock:
        cat = catalog()
        db = history_db()
        for doc_id in list(cat):
            d = cat[doc_id]
            if d.get("kind") == "rule":
                continue
            origs = [v.get("original") for v in d.get("versions") or [] if v.get("original")]
            if not origs or not all(_under_any(o, roots) and not _under_any(o, keep_roots) for o in origs):
                continue
            for v in d.get("versions") or []:
                f = v.get("file")
                if f and _ours(f) and os.path.isfile(f):
                    try:
                        os.remove(f)
                    except OSError:
                        pass
            lf = d.get("latest_file")
            if lf and _ours(lf) and os.path.isfile(lf):
                try:
                    os.remove(lf)
                except OSError:
                    pass
            cat.pop(doc_id, None)
            db.pop(doc_id, None)
            removed += 1
        if removed:
            _save_catalog(cat)
            _write_cached(HISTORY_FILE, db)
    if removed:
        _notify()
    return removed


# ── 예전 데이터 옮기기 (넣을 때 가리던 버전 → 원문 저장) ─────
def migrate_plain():
    """예전 판(가린 글로 저장)을 가명표로 되돌려 원문으로 다시 쓴다. 옮긴 문서 수."""
    n = 0
    with _lock:
        cat = catalog()
        for doc_id, d in cat.items():
            vs = d.get("versions") or []
            if not vs or all(v.get("plain") for v in vs):
                continue
            for v in vs:
                if not v.get("plain"):
                    v["body"] = masker.restore(v.get("body") or "") or ""
                    v["plain"] = True
            d["title"] = masker.restore(d.get("title") or "") or d.get("title")
            _rebuild_family(d, cat)
            n += 1
        if n:
            _save_catalog(cat)
            log_activity("migrate", f"예전에 가려서 저장한 문서 {n}건을 원문으로 옮겼어요")
    if n:
        _notify()
    return n


def recount_pii():
    """마스킹 모델이 준비된 뒤, 규칙으로만 센 판의 '가릴 정보 수'를 다시 센다.

    모델 추론은 잠금 밖에서 하고(검사 요청을 막지 않게), 판 사이에 잠깐 쉰다.
    """
    eng = masker.engine_status()["engine"]
    todo = []
    for doc_id, d in catalog().items():
        for i, v in enumerate(d.get("versions") or []):
            if v.get("pii_engine") != eng:
                todo.append((doc_id, i, v.get("sha"), (v.get("body") or "")[:20000]))
    results = {}
    for doc_id, i, sha, body in todo:
        sp = masker.learn(body)
        results[(doc_id, i, sha)] = (sum(1 for f in sp if not f["hold"]), sum(1 for f in sp if f["hold"]))
        time.sleep(0.05)
    if not results:
        return 0
    with _lock:
        cat = catalog()
        for (doc_id, i, sha), (n, h) in results.items():
            vs = (cat.get(doc_id) or {}).get("versions") or []
            if i < len(vs) and vs[i].get("sha") == sha:
                vs[i].update(masked_count=n, holds=h, pii_engine=eng)
        _save_catalog(cat)
    return len(results)


_prewarm_q = []
_prewarm_ev = threading.Event()


def prewarm(doc_ids=None):
    """검색 조각·제목을 미리 훑어 둔다. 보내기 직전에는 캐시만 쓰므로 검사가 빨라진다."""
    cat = catalog()
    for doc_id in (doc_ids or list(cat)):
        d = cat.get(doc_id) or {}
        texts = [d.get("title") or ""] + [c.get("text") or "" for c in (d.get("chunks") or [])[:300]]
        _prewarm_q.extend(t for t in texts if t.strip() and len(t) <= 6000)
    _prewarm_ev.set()


def start_prewarm_loop():
    def loop():
        while True:
            _prewarm_ev.wait()
            _prewarm_ev.clear()
            while _prewarm_q:
                t = _prewarm_q.pop(0)
                try:
                    masker.detect(t)
                except Exception:
                    pass
                time.sleep(0.03)  # 뒤에서 천천히: 앞에서 하는 검사·화면을 막지 않게
            try:
                if masker.engine_status()["model"]:
                    recount_pii()
            except Exception:
                pass
            try:
                import maskmodel
                maskmodel.flush_cache()
            except Exception:
                pass
    threading.Thread(target=loop, name="mask-prewarm", daemon=True).start()


# ── 읽기 ────────────────────────────────────────────────
def latest_records():
    out = []
    for doc_id, d in catalog().items():
        vs = d.get("versions") or []
        if not vs:
            continue
        L = vs[-1]
        chunks = d.get("chunks") or []
        for c in chunks:
            key = f"{d.get('slug')}.md" if len(chunks) == 1 else f"{d.get('slug')}.md#P{c.get('i')}"
            out.append({
                "key": key,
                "doc_id": doc_id,
                "title": d.get("title"),
                "kind": d.get("kind"),
                "version": f"v{L.get('v')}",
                "date": L.get("date"),
                "evidence_id": c.get("evidence_id"),
                "text": c.get("text"),
                "section": c.get("section"),
                "para": c.get("i"),
                "line": c.get("line"),
                "file": d.get("latest_file"),
                "original": L.get("original"),
                "fmt": L.get("fmt"),
            })
    return out


def doc_detail(doc_id):
    d = catalog().get(doc_id)
    if d is None:
        raise KeyError(doc_id)
    vs = d.get("versions") or []
    return {
        "doc_id": doc_id,
        "title": d.get("title"),
        "kind": d.get("kind"),
        "slug": d.get("slug"),
        "version": d.get("version"),
        "versions": [{"v": v.get("v"), "date": v.get("date"), "original": v.get("original"),
                      "aliases": v.get("aliases") or [], "file": v.get("file"),
                      "masked_count": v.get("masked_count", 0), "fmt": v.get("fmt")}
                     for v in vs],
        "history": history_db().get(doc_id) or [],
        "body": vs[-1].get("body") if vs else "",
        "latest_file": d.get("latest_file"),
        "chunks": d.get("chunks") or [],
    }


def counts():
    cat = catalog().values()
    return {
        "latest": sum(1 for d in cat if d.get("kind") == "doc"),
        "history": sum(max(0, len(d.get("versions") or []) - 1) for d in cat),
        "chats": sum(1 for d in cat if d.get("kind") == "chat"),
        "rules": sum(1 for d in cat if d.get("kind") == "rule"),
    }


# ── inbox 감시 ──────────────────────────────────────────
def scan_inbox():
    results = []
    for p in sorted(config.INBOX.iterdir(), key=lambda x: x.name):
        if p.is_dir() or p.name.startswith(".") or p.name.startswith("~$"):
            continue
        try:
            st = p.stat()
        except OSError:
            continue
        sig = f"{st.st_size}:{st.st_mtime}"
        key = str(p)
        if _seen.get(key) != sig:
            _seen[key] = sig
            continue
        done = config.INBOX / DONE_DIR_NAME
        done.mkdir(parents=True, exist_ok=True)
        target = done / p.name
        if target.exists():
            target = done / f"{p.stem}_{int(time.time())}{p.suffix}"
        shutil.move(str(p), str(target))
        _seen.pop(key, None)
        results.append(ingest_file(target, original=str(target)))
    return results


def start_watcher(interval=2.0):
    def loop():
        while True:
            try:
                scan_inbox()
            except Exception as e:
                try:
                    log_activity("error", f"inbox 감시 오류: {e}")
                except Exception:
                    pass
            time.sleep(interval)

    t = threading.Thread(target=loop, name="inbox-watch", daemon=True)
    t.start()
    return t


# ── 변경 알림 ───────────────────────────────────────────
def on_change(fn):
    _listeners.append(fn)


def _notify():
    for fn in list(_listeners):
        try:
            fn()
        except Exception:
            pass
