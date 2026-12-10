"""파일 관리자의 '한 번에 찾는 곳'과 '연결한 폴더' 색인 상태.

연결한 폴더(설정 sources)의 읽을 수 있는 파일은 원문 그대로 볼트에 넣는다(내 PC 안).
볼트는 같은 문서의 판을 묶어 최신판만 latest/(AutoRAG 검색 공간)에 두고 예전 판은 이력으로 뺀다.
"""
import os
import re
import threading
import time
from pathlib import Path

import config
import vault
from extract import SUPPORTED

SEEN = config.PRIVATE / "seen-files.json"
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "env", ".obsidian", "정리됨",
             "$recycle.bin", "system volume information", "windows", "program files", "program files (x86)",
             "programdata", "appdata", "site-packages", "dist", "build", "bin", "obj", "target", "out",
             ".idea", ".vscode", ".cache", "cache", "caches", "temp", "tmp", "logs", "log", "assets",
             "packages", ".gradle", ".m2", ".nuget", "deps"}
SKIP_EXT = {".log", ".lock", ".map", ".min.js"}
MAX_FILES = 5000
MAX_FILE_BYTES = 5 * 1024 * 1024   # 이보다 큰 파일은 넣지 않는다 (로그·덤프)
PER_PASS = 300                     # 한 번에 넣는 파일 수 (나머지는 다음 차례에)
UNREADABLE_HINT = {".hwp": "HWPX로 저장", ".doc": "DOCX로 저장", ".ppt": "PPTX로 저장",
                   ".xls": "XLSX로 저장", ".jpg": "글자 인식 필요", ".jpeg": "글자 인식 필요",
                   ".png": "글자 인식 필요"}
_lock = threading.RLock()
_state = {"syncing": False, "last": None, "added": 0}

AUTORAG_DOCS = "https://github.com/Marker-Inc-Korea/AutoRAG/blob/main/docs/datasources/"


def source_paths():
    import files
    return [p for p in files._source_paths() if p]


def is_drive_root(path):
    p = os.path.abspath(str(path))
    return os.path.dirname(p.rstrip("\\/")) in ("", p.rstrip("\\/")) or len(p.rstrip("\\/")) <= 3


_SYSTEM_ROOTS = {"windows", "program files", "program files (x86)", "programdata"}   # 드라이브 바로 아래


def check_source(path):
    """연결해도 되는 폴더인가. 안 되면 이유 문자열."""
    p = Path(path)
    if not p.is_dir():
        return "폴더를 찾지 못했어요"
    if is_drive_root(p):
        return "드라이브 전체는 연결할 수 없어요. 문서가 있는 폴더를 골라 주세요"
    # 경로 조각 단위로 본다 (D:\\windows_backup 이나 내 문서\\windowsnotes 같은 폴더는 막지 않는다)
    parts = [x.lower() for x in p.parts]
    if (len(parts) > 1 and parts[1] in _SYSTEM_ROOTS) or "appdata" in parts[1:]:
        return "시스템 폴더는 연결할 수 없어요"
    if p.resolve() == Path.home().resolve():
        return "사용자 폴더 전체는 너무 커요. 문서·바탕 화면처럼 문서가 있는 폴더를 골라 주세요"
    return None


def walk(root, limit=MAX_FILES):
    n = 0
    for dirpath, dirnames, names in os.walk(root):
        dirnames[:] = [d for d in dirnames if d.lower() not in SKIP_DIRS and not d.startswith((".", "$", "~"))]
        for nm in names:
            if nm.startswith((".", "~$")):
                continue
            yield Path(dirpath) / nm
            n += 1
            if n >= limit:
                return


# ── 연결 폴더 → 볼트 동기화 ─────────────────────────────
def sync(paths=None):
    """연결 폴더에서 새로 생기거나 바뀐 파일을 볼트에 넣는다. 넣은 수."""
    with _lock:
        if _state["syncing"]:
            return 0
        _state["syncing"] = True
    added = 0
    try:
        seen = config.read_json(SEEN, {})
        if not isinstance(seen, dict):
            seen = {}
        if _has_pypdf():
            seen = {k: v for k, v in seen.items() if not str(v).startswith("nopdf:")}
        todo = []
        skipped = 0
        need_pdf = 0
        for root in (paths or source_paths()):
            if not Path(root).is_dir() or check_source(root):
                continue
            for p in walk(root):
                ext = p.suffix.lower()
                if ext not in SUPPORTED or ext in SKIP_EXT:
                    continue
                try:
                    st = p.stat()
                except OSError:
                    continue
                sig = f"{st.st_size}:{int(st.st_mtime)}"
                if seen.get(str(p)) == sig:
                    continue
                if st.st_size > MAX_FILE_BYTES:
                    seen[str(p)] = sig
                    skipped += 1
                    continue
                todo.append((st.st_mtime, p, sig))
        todo.sort(key=lambda x: (x[0], str(x[1])))   # 오래된 판부터 넣어야 판 순서가 맞다
        later = max(0, len(todo) - PER_PASS)
        for _, p, sig in todo[:PER_PASS]:
            time.sleep(0.02)  # 큰 폴더를 처음 연결해도 PC 가 버벅이지 않게 천천히 넣는다
            seen[str(p)] = sig
            if not _worth_ingesting(p):
                skipped += 1
                continue
            try:
                r = vault.ingest_file(p, original=str(p), quiet=True)
                if r.get("status") == "ok":
                    added += 1
                elif r.get("status") in ("unsupported", "empty"):
                    skipped += 1
                    if "pypdf" in (r.get("message") or ""):
                        seen[str(p)] = "nopdf:" + sig   # 패키지를 깔면 다시 읽는다
                        need_pdf += 1
            except Exception as e:
                vault.log_activity("error", f"{p.name}: {e}")
        if todo:
            config.write_json(SEEN, seen)
            vault.log_activity("sync", f"연결한 폴더에서 {min(len(todo), PER_PASS)}개 확인 · 새로 넣음 {added}개"
                                       f"{f' · 건너뜀 {skipped}개' if skipped else ''}{f' · 남은 {later}개는 다음 차례에' if later else ''}")
            if need_pdf:
                vault.log_activity("skip", f"PDF {need_pdf}개는 pypdf 가 없어 못 읽었어요. start.bat 을 다시 실행하면 설치돼요")
            if later:
                threading.Timer(5.0, sync).start()
    finally:
        with _lock:
            _state.update(syncing=False, last=time.time(), added=added)
    return added


def _has_pypdf():
    try:
        import pypdf  # noqa: F401
        return True
    except Exception:
        return False


def _worth_ingesting(p):
    """설정·기록 파일처럼 문서가 아닌 것은 넣지 않는다."""
    ext = p.suffix.lower()
    if ext == ".json":
        # AI 대화 내보내기만 넣는다 (앱 설정 json 은 넣지 않는다)
        try:
            from extract import extract
            return extract(p)["kind"] == "chat"
        except Exception:
            return False
    if ext in (".csv", ".txt", ".md"):
        try:
            return p.stat().st_size <= 1024 * 1024
        except OSError:
            return False
    return True


def forget(root):
    """root 아래 파일을 '이미 읽음' 기록에서 지운다."""
    r = os.path.normcase(os.path.abspath(root)).rstrip("\\/")
    with _lock:
        seen = config.read_json(SEEN, {})
        if not isinstance(seen, dict):
            return
        keep = {k: v for k, v in seen.items()
                if not (os.path.normcase(k) == r or os.path.normcase(k).startswith(r + os.sep))}
        if len(keep) != len(seen):
            config.write_json(SEEN, keep)


def cleanup_bad_sources():
    """드라이브 전체·시스템 폴더 연결을 끊고, 거기서만 넣은 문서를 볼트에서 뺀다(원본 파일은 그대로)."""
    srcs = list(config.load_settings().get("sources") or [])
    bad = [x for x in srcs if check_source(x) and Path(x).exists()]
    if not bad:
        return 0
    keep = [x for x in srcs if x not in bad]
    config.save_settings({"sources": keep})
    n = vault.remove_docs_from(bad, keep_roots=keep)
    vault.log_activity("sync", f"연결할 수 없는 폴더({', '.join(bad)})를 끊고, 거기서 넣은 문서 {n}개를 목록에서 뺐어요 (원본 파일은 그대로)")
    return n


def start_sync_loop(interval=60.0):
    def loop():
        while True:
            try:
                sync()
            except Exception as e:
                try:
                    vault.log_activity("error", f"폴더 동기화 오류: {e}")
                except Exception:
                    pass
            time.sleep(interval)
    t = threading.Thread(target=loop, name="source-sync", daemon=True)
    t.start()
    return t


def sync_state():
    with _lock:
        return dict(_state)


# ── 색인 상태 (AutoRAG가 색인한 파일) ──────────────────
def _index_by_original():
    idx = {}
    for doc_id, d in vault.catalog().items():
        vs = d.get("versions") or []
        for i, v in enumerate(vs):
            info = {"doc_id": doc_id, "v": v.get("v"), "latest": i == len(vs) - 1,
                    "pii": v.get("masked_count") or 0, "holds": v.get("holds") or 0,
                    "title": d.get("title"), "kind": d.get("kind"), "slug": d.get("slug"),
                    "latest_file": d.get("latest_file"), "versions": len(vs)}
            if v.get("original"):
                idx[os.path.normcase(v["original"])] = info
            for a in v.get("aliases") or []:
                idx[os.path.normcase(a)] = {**info, "duplicate": True}
    return idx


def file_status(p, idx=None):
    idx = _index_by_original() if idx is None else idx
    info = idx.get(os.path.normcase(str(p)))
    ext = Path(p).suffix.lower()
    if info is None:
        if ext in UNREADABLE_HINT or (ext and ext not in SUPPORTED):
            hint = UNREADABLE_HINT.get(ext)
            return {"state": "unreadable", "label": "못 읽는 형식" + (f" · {hint}" if hint else "")}
        if ext in SUPPORTED:
            return {"state": "pending", "label": "색인 대기"}
        return {"state": "none", "label": ""}
    if info.get("duplicate"):
        return {**info, "state": "duplicate", "label": "동일본 · 합침"}
    if info["latest"]:
        return {**info, "state": "latest", "label": f"최신 v{info['v']}"}
    return {**info, "state": "history", "label": f"이력 v{info['v']} · 검색 제외"}


_memo = {}


def _cached(key, fn, ttl=20.0):
    """폴더를 훑는 무거운 계산은 잠깐 기억해 둔다 (화면을 누를 때마다 다시 훑지 않게)."""
    hit = _memo.get(key)
    sig = (tuple(source_paths()), sync_state().get("last"), len(vault.catalog()))
    if hit and hit[0] == sig and time.time() - hit[1] < ttl:
        return hit[2]
    val = fn()
    _memo[key] = (sig, time.time(), val)
    return val


def overview():
    return _cached("overview", _overview)


def places():
    return _cached("places", _places, ttl=60.0)


def _overview():
    """연결 폴더별 색인 수와 전체 요약 칩."""
    idx = _index_by_original()
    folders, unread = [], 0
    for root in source_paths():
        rp = Path(root)
        n_latest = n_hist = n_files = 0
        if rp.is_dir():
            for p in walk(rp):
                n_files += 1
                st = file_status(p, idx)
                if st["state"] == "latest":
                    n_latest += 1
                elif st["state"] == "history":
                    n_hist += 1
                elif st["state"] == "unreadable" and p.suffix.lower() in UNREADABLE_HINT:
                    unread += 1
        folders.append({"path": str(rp), "name": rp.name or str(rp), "exists": rp.is_dir(),
                        "files": n_files, "latest": n_latest, "history": n_hist})
    c = vault.counts()
    return {"folders": folders,
            "chips": {"latest": c["latest"] + c["chats"] + c["rules"], "history": c["history"],
                      "unreadable": unread},
            "sync": sync_state()}


# ── 한 번에 찾는 곳 ─────────────────────────────────────
def _count(paths, pred, limit=MAX_FILES):
    n = 0
    for root in paths:
        if Path(root).is_dir():
            n += sum(1 for p in walk(root, limit) if pred(p))
    return n


def _home(*parts):
    return Path.home().joinpath(*parts)


def _places():
    srcs = source_paths()
    kakao = _count(srcs, lambda p: re.search(r"kakaotalk|카카오톡|카톡", p.name, re.I) is not None)
    mails = _count(srcs, lambda p: p.suffix.lower() == ".eml")
    chats = vault.counts()["chats"]
    obsidian = [s for s in srcs if (Path(s) / ".obsidian").is_dir()]
    obs_notes = _count(obsidian, lambda p: p.suffix.lower() == ".md") if obsidian else 0
    cc = _home(".claude", "projects")
    cx = _home(".codex", "sessions")
    sessions = 0
    for d in (cc, cx):
        if d.is_dir():
            sessions += sum(1 for p in walk(d, 2000) if p.suffix.lower() in (".jsonl", ".json"))
    drives = [p for p in (_home("Google Drive"), _home("내 드라이브"), Path("G:/내 드라이브"),
                          Path("G:/My Drive"), _home("OneDrive"), _home("Dropbox")) if p.is_dir()]
    files_total = _count(srcs, lambda p: True)

    def card(key, name, connected, detail, action=None, action_label=None, docs=None):
        return {"key": key, "name": name, "connected": bool(connected), "detail": detail,
                "action": action, "action_label": action_label,
                "docs": (AUTORAG_DOCS + docs) if docs else None}

    return [
        card("folders", "내 PC 폴더", bool(srcs), f"{len(srcs)}곳 · {files_total:,}개" if srcs else "연결한 폴더 없음",
             None if srcs else "add-folder", None if srcs else "폴더 추가"),
        card("kakao", "카카오톡", kakao > 0, f"대화 내보내기 {kakao}개" if kakao else "내보낸 대화 파일을 넣어 주세요",
             None if kakao else "add-folder", None if kakao else "넣기", "kakaotalk.md"),
        card("mail", "메일", mails > 0, f".eml {mails}통" if mails else "연결 안 됨",
             None if mails else "docs", None if mails else "연결하기", "gmail.md"),
        card("obsidian", "Obsidian 노트", bool(obsidian), f"노트 보관함 {obs_notes}개" if obsidian else "연결 안 됨",
             None if obsidian else "add-folder", None if obsidian else "보관함 추가", "obsidian.md"),
        card("coding", "코딩 AI 기록", sessions > 0,
             f"Claude Code · Codex 세션 {sessions}개" if sessions else "세션 기록 없음",
             "docs", "연결하기" if not sessions else "AutoRAG로 연결", "wombat.md"),
        card("ai-chat", "AI 대화 기록", chats > 0, f"대화 {chats}개 정리됨" if chats else "대화 내보내기를 넣어 주세요",
             None if chats else "add-folder", None if chats else "넣기"),
        card("drive", "클라우드 드라이브", bool(drives),
             f"동기화 폴더 {len(drives)}개" if drives else "동기화 폴더 없음",
             "add-folder" if drives else "docs", "폴더 추가" if drives else "연결하기", "cloud-drives.md"),
        card("slack", "Slack", False, "연결 안 됨", "docs", "연결하기", "slack.md"),
        card("notion", "Notion", False, "연결 안 됨", "docs", "연결하기", "notion.md"),
        card("discord", "Discord", False, "연결 안 됨", "docs", "연결하기", "discord.md"),
        card("telegram", "Telegram", False, "연결 안 됨", "docs", "연결하기", "telegram.md"),
        card("whatsapp", "WhatsApp", False, "읽기 전용", "docs", "연결하기", "whatsapp.md"),
        card("github", "GitHub · Gist", False, "이슈 · PR · Gist", "docs", "연결하기", "github.md"),
        card("photos", "사진 · 스크린샷", False, "글자와 모양으로 찾기", "docs", "켜기", "photos.md"),
        card("rss", "RSS · 뉴스", False, "구독한 피드", "docs", "추가하기", "rss.md"),
        card("browser", "브라우저 기록", False, "별도 기록 서버 필요", "docs", "설정 방법", "browser-history.md"),
    ]
