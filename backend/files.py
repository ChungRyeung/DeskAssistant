"""파일 관리자: 연결한 폴더 둘러보기, 미리보기, 정리 계획 → 실행 → 되돌리기.

파일을 바꾸기 전에 늘 '이전 경로 → 새 경로' 계획을 먼저 돌려준다. 지울 파일은
목록으로만 돌려주고 휴지통 이동은 화면 쪽이 한다.
"""
import hashlib
import os
import re
import secrets
import shutil
import time
from pathlib import Path

import config
import masker
import vault
from extract import KIND_BY_EXT, SUPPORTED, Unsupported, extract

MOVES = config.PRIVATE / "moves.json"
OUTSIDE = "연결한 폴더 밖이에요"
BIG = 50 * 1024 * 1024

CATS = [
    ("회의록", re.compile(r"회의|meeting|minutes", re.I), None),
    ("규칙", re.compile(r"규칙|정책|규정|policy|rule|가이드", re.I), None),
    ("메일", None, {".eml", ".msg"}),
    ("대화", re.compile(r"kakaotalk|카톡|대화|chat|conversation", re.I), None),
    ("발표", None, {".pptx", ".ppt", ".key"}),
    ("자료", None, {".pdf", ".hwp", ".hwpx", ".docx", ".doc", ".xlsx", ".xls", ".csv",
                  ".jpg", ".jpeg", ".png", ".txt", ".md", ".json"}),
]
KEEP_EXT = {".exe", ".msi", ".zip", ".7z", ".dmg", ".iso"}
IMAGE_EXT = {".jpg", ".jpeg", ".png"}


def default_sources():
    """설정 sources 가 비었을 때 연결하는 폴더: 예시 자료 폴더(있으면)만."""
    d = config.DATA_DIR / "예시 자료"
    return [str(d)] if d.is_dir() else []


def _source_paths():
    return list(config.load_settings().get("sources") or []) or default_sources()


def sources():
    return [{"path": p, "name": Path(p).name or p, "exists": Path(p).is_dir()}
            for p in _source_paths()]


def _under(p, root):
    try:
        p.relative_to(root)
        return True
    except ValueError:
        return False


def _allowed(p):
    try:
        rp = Path(p).resolve()
    except (OSError, RuntimeError):
        return False
    roots = [Path(s) for s in _source_paths()] + [config.DATA_DIR]
    for r in roots:
        try:
            if _under(rp, r.resolve()):
                return True
        except (OSError, RuntimeError):
            continue
    return False


def _kind_of(p):
    if p.is_dir():
        return "폴더"
    ext = p.suffix.lower()
    return KIND_BY_EXT.get(ext) or (ext.lstrip(".").upper() if ext else "파일")


def _original_index():
    idx = {}
    for doc_id, d in vault.catalog().items():
        vs = d.get("versions") or []
        for i, v in enumerate(vs):
            info = {"doc_id": doc_id, "v": v.get("v"), "latest": i == len(vs) - 1,
                    "masked": v.get("masked_count") or 0}
            if v.get("original"):
                idx[v["original"]] = info
            for a in v.get("aliases") or []:
                idx[a] = {**info, "duplicate": True}
    return idx


def listdir(path):
    import sources
    p = Path(path)
    if not _allowed(p) or not p.is_dir():
        raise PermissionError(OUTSIDE)
    idx = sources._index_by_original()
    kids = [c for c in p.iterdir() if not c.name.startswith((".", "~$"))]

    def mtime(c):
        try:
            return c.stat().st_mtime
        except OSError:
            return 0
    kids.sort(key=lambda c: (not c.is_dir(), -mtime(c)))
    items = []
    counts = {"latest": 0, "history": 0, "duplicate": 0, "unreadable": 0, "pending": 0}
    for c in kids[:500]:
        try:
            st = c.stat()
        except OSError:
            continue
        stt = {"state": "folder", "label": ""} if c.is_dir() else sources.file_status(c, idx)
        if stt["state"] in counts:
            counts[stt["state"]] += 1
        items.append({"name": c.name, "path": str(c), "dir": c.is_dir(),
                      "size": st.st_size, "mtime": st.st_mtime, "kind": _kind_of(c),
                      "state": stt["state"], "status": stt["label"],
                      "pii": stt.get("pii", 0) if stt["state"] == "latest" else 0,
                      "masked": stt.get("pii", 0), "doc_id": stt.get("doc_id"),
                      "readable": c.suffix.lower() in SUPPORTED})
    root = next((r for r in _source_paths() if _under(p.resolve(), Path(r).resolve())), None)
    crumbs = []
    if root:
        rp = Path(root).resolve()
        cur = p.resolve()
        chain = [cur] + [a for a in cur.parents if _under(a, rp)]
        crumbs = [{"name": c.name or str(c), "path": str(c)} for c in reversed(chain)]
    return {"path": str(p), "items": items, "counts": counts, "crumbs": crumbs}


def preview(path):
    import sources
    p = Path(path)
    if not _allowed(p) or not p.is_file():
        raise PermissionError(OUTSIDE)
    st = sources.file_status(p)
    base = {"path": str(p), "name": p.name, "state": st["state"], "status": st["label"],
            "mtime": p.stat().st_mtime, "kind": _kind_of(p)}
    try:
        ex = extract(p)
    except Unsupported as e:
        return {**base, "supported": False, "message": str(e)}
    text = (ex["text"] or "")[:6000]
    spans = [{"start": f["start"], "end": f["end"],
              "kind": masker.KIND_LABEL.get(f["kind"], f["kind"]), "hold": f["hold"]}
             for f in masker.detect(text)]
    doc = None
    if st.get("doc_id"):
        d = vault.catalog().get(st["doc_id"]) or {}
        vs = d.get("versions") or []
        doc = {"doc_id": st["doc_id"], "title": d.get("title"), "version": d.get("version"),
               "latest_file": d.get("latest_file"),
               "latest_name": f"latest/{Path(d.get('latest_file') or '').name}" if d.get("latest_file") else None,
               "versions": [{"v": v.get("v"), "date": v.get("date"),
                             "name": Path(v.get("original") or "").name if v.get("original") else None,
                             "latest": i == len(vs) - 1} for i, v in enumerate(vs)][::-1]}
    return {**base, "supported": True, "title": ex["title"], "fmt": ex["fmt"], "text": text,
            "spans": spans, "pii": sum(1 for x in spans if not x["hold"]),
            "pii_hold": sum(1 for x in spans if x["hold"]), "doc": doc}


def _sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


_MESSY = re.compile(r"복사본|\(\d+\)|copy|사본", re.I)
_TAIL = re.compile(r"(\s\(\d+\)|\s-\s복사본.*|[\s_]?copy)$", re.I)
_DATEISH = re.compile(r"회의|대화|카톡|kakaotalk|메일|일정", re.I)


def _clean_name(p, mtime):
    stem, ext = p.stem, p.suffix
    stem = _TAIL.sub("", stem)
    if not re.search(r"\d{4}-\d{2}-\d{2}", stem) and _DATEISH.search(stem):
        stem = re.sub(r"kakaotalk_\d+_", "", stem, flags=re.I).strip(" _")
        stem = f"{time.strftime('%Y-%m-%d', time.localtime(mtime))} {stem}"
    return stem + ext


def _category(p, by):
    if by == "date":
        return time.strftime("%Y-%m", time.localtime(p.stat().st_mtime))
    name, ext = p.name, p.suffix.lower()
    for cat, pat, exts in CATS:
        if (pat and pat.search(name)) or (exts and ext in exts):
            return cat
    return None


def plan(folder, dest_root=None, by="type"):
    folder = Path(folder)
    if not _allowed(folder):
        raise PermissionError(OUTSIDE)
    dest = Path(dest_root) if dest_root else folder
    if not _allowed(dest):
        raise PermissionError("정리할 곳이 연결한 폴더 밖이에요")
    seen = {}
    if dest.is_dir():
        for root, _, names in os.walk(dest):
            if Path(root) == folder:
                continue
            for n in names:
                fp = Path(root) / n
                try:
                    if fp.stat().st_size < BIG:
                        seen.setdefault(_sha(fp), fp)
                except OSError:
                    continue
    targets = [c for c in folder.iterdir() if c.is_file() and not c.name.startswith(".")]
    hashes = {}
    for c in targets:
        try:
            if c.stat().st_size < BIG:
                hashes[c] = _sha(c)
        except OSError:
            continue
    for c in sorted(hashes, key=lambda c: (bool(_MESSY.search(c.name)), c.stat().st_mtime, c.name)):
        seen.setdefault(hashes[c], c)
    steps = []
    for c in sorted(targets, key=lambda c: str(c)):
        h = hashes.get(c)
        if h and seen.get(h) not in (None, c):
            steps.append({"from": str(c), "to": None, "action": "trash",
                          "note": f"동일본 · {seen[h].name}"})
            continue
        if c.suffix.lower() in KEEP_EXT:
            steps.append({"from": str(c), "to": None, "action": "keep", "note": "관련 없음"})
            continue
        cat = _category(c, by)
        if not cat:
            steps.append({"from": str(c), "to": None, "action": "keep", "note": "관련 없음"})
            continue
        target = dest / cat / _clean_name(c, c.stat().st_mtime)
        note = "새 폴더" if not (dest / cat).exists() else ""
        if c.suffix.lower() in IMAGE_EXT:
            note += " · 글자 인식 필요"
        steps.append({"from": str(c), "to": str(target), "action": "move",
                      "category": cat, "note": note})
    kept = sum(1 for s in steps if s["action"] == "keep")
    return {"id": secrets.token_hex(4), "folder": str(folder), "dest": str(dest),
            "steps": steps, "changes": len(steps) - kept, "kept": kept}


def apply(plan_obj):
    moved, trash, ingested = [], [], []
    for s in plan_obj.get("steps") or []:
        src = s.get("from")
        if not src or not _allowed(src):
            continue
        act = s.get("action")
        if act == "move":
            to = s.get("to")
            if not to or not _allowed(to):
                continue
            to = Path(to)
            to.parent.mkdir(parents=True, exist_ok=True)
            k = 1
            while to.exists():
                # 앞서 붙인 번호 위에 덧붙는다 (원래 동작)
                to = to.with_name(f"{to.stem} ({k}){to.suffix}")
                k += 1
            shutil.move(src, to)
            moved.append({"from": src, "to": str(to)})
            if to.suffix.lower() in SUPPORTED:
                try:
                    ingested.append(vault.ingest_file(to, original=str(to)))
                except Exception as e:
                    ingested.append({"status": "error", "file": to.name, "message": str(e)})
        elif act == "trash":
            trash.append(src)
    log = config.read_json(MOVES, [])
    log.insert(0, {"id": plan_obj.get("id"), "t": time.time(), "moves": moved, "trash": trash})
    config.write_json(MOVES, log[:50])
    vault.log_activity("organize", f"파일 정리 {len(moved)}건 이동, {len(trash)}건 휴지통")
    return {"moved": moved, "trash": trash, "ingested": ingested}


def undo(batch_id=None):
    log = config.read_json(MOVES, [])
    if not log:
        return {"restored": 0}
    rec = next((r for r in log if batch_id and r.get("id") == batch_id), None) or log[0]
    n, dirs = 0, set()
    for m in reversed(rec.get("moves") or []):
        to, src = Path(m["to"]), Path(m["from"])
        if to.exists() and not src.exists():
            src.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(to), str(src))
            dirs.add(to.parent)
            n += 1
    for d in sorted(dirs, key=lambda d: len(d.parts), reverse=True):
        try:
            d.rmdir()
        except OSError:
            pass
    log.remove(rec)
    config.write_json(MOVES, log)
    return {"restored": n,
            "trash_note": "휴지통으로 보낸 파일은 휴지통에서 복원해 주세요" if rec.get("trash") else None}


def move_log():
    return config.read_json(MOVES, [])
