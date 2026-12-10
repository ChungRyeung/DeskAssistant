"""검색: AutoRAG(켜 둔 프로세스, 안 되면 CLI)를 먼저 쓰고, 쓸 수 없거나 실패하면 로컬 2-gram 검색.

AutoRAG 는 latest/ 만 색인한다. 결과는 {source, score, content, method, _rec}
꼴의 hit 와 vault_map 으로 돌려준다.
"""
import json
import os
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path

import config
import vault
from corpus import coverage

CFG = config.AUTORAG_DIR / "config.json"
EMBEDDER = "native:Qwen/Qwen3-Embedding-0.6B"
SYNC_BUSY = "another sync is in progress"

_state = {"backend": "local", "autorag": "NOT_CHECKED", "last_refresh": None,
          "refreshing": False, "message": "", "indexed_at": None, "doc_count": 0,
          "resident": "off", "resident_msg": ""}
_records = []
_lock = threading.RLock()
_refresh_timer = None
_refresh_again = False


def status():
    with _lock:
        return {**_state, "records": len(_records)}


# ── CLI ─────────────────────────────────────────────────
def _autorag_bin():
    cmd = config.load_settings().get("autorag_cmd") or "autorag"
    node = shutil.which("node")
    bundled = config.PROJECT_DIR / "node_modules" / "@autorag" / "librarian" / "dist" / "cli" / "index.js"
    stale = cmd.lower().endswith(".js") and not os.path.isfile(cmd)   # 예전 설정의 AutoRAG-main 경로 등
    if (cmd == "autorag" or stale) and not os.environ.get("AUTORAG_CMD"):
        if node and bundled.is_file():
            return [node, str(bundled)]
    if cmd.lower().endswith(".js") and os.path.isfile(cmd):
        return [node, cmd] if node else None
    exe = shutil.which(cmd) or (cmd if os.path.isfile(cmd) else None)
    if not exe:
        return None
    if exe.lower().endswith((".cmd", ".bat")):
        js = Path(exe).parent / "node_modules" / "@autorag" / "librarian" / "dist" / "cli" / "index.js"
        if js.is_file() and node:
            return [node, str(js)]
    return [exe]


def _parse_output(out):
    """출력 전체를 먼저 JSON 으로 읽고, 안 되면 뒤 줄부터 dict 인 줄만 받는다."""
    try:
        data = json.loads(out)
        return data if isinstance(data, dict) else None
    except ValueError:
        pass
    for line in reversed(out.splitlines()):
        line = line.strip()
        if not line:
            continue
        try:
            data = json.loads(line)
        except ValueError:
            continue
        if isinstance(data, dict):
            return data
    return None


def _env():
    env = {**os.environ, "AUTORAG_CONFIG": str(CFG)}
    if os.name == "nt":
        # AutoRAG 는 보조 프로그램을 풀 때 PATH 의 첫 tar 를 쓴다. Git 의 tar 는 C: 경로를
        # 원격 주소로 읽어 실패하므로 Windows 기본 tar 가 먼저 오게 한다
        sys32 = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32")
        env["PATH"] = sys32 + os.pathsep + env.get("PATH", "")
    # AutoRAG 2.x 는 workspacePath 안의 .autorag/bin 에 minsync 를 설치한다.
    for local_bin in (config.AUTORAG_DIR / "bin", config.AUTORAG_DIR / ".autorag" / "bin"):
        if local_bin.is_dir():
            env["PATH"] = str(local_bin) + os.pathsep + env["PATH"]
    return env


def _run(args, timeout=180):
    head = _autorag_bin()
    if not head:
        return 127, None, "autorag CLI 없음"
    env = _env()
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    try:
        p = subprocess.run([*head, *args], capture_output=True, timeout=timeout, env=env,
                           creationflags=flags)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, None, str(e)
    out = p.stdout.decode("utf-8", errors="replace").strip()
    err = p.stderr.decode("utf-8", errors="replace")[-600:]
    return p.returncode, _parse_output(out), err


# ── 초기화·갱신 ─────────────────────────────────────────
def init_autorag():
    if config.load_settings().get("retrieval_backend") == "local":
        _state.update(backend="local", autorag="DISABLED",
                      message="설정에서 로컬 검색만 쓰도록 했어요")
        return
    if not _autorag_bin():
        _state.update(backend="local", autorag="NOT_INSTALLED",
                      message="AutoRAG CLI가 없어 로컬 검색으로 동작 중 "
                              "(start.bat 을 다시 실행하면 npm install 로 깔려요 · Node 24+ 필요)")
        return
    config.AUTORAG_DIR.mkdir(parents=True, exist_ok=True)
    if not CFG.exists():
        code, _, err = _run(["init", "--config", str(CFG), "--search-paths", str(config.LATEST),
                             "--workspace", str(config.AUTORAG_DIR), "--embedder-id", EMBEDDER,
                             "--force", "--json"], timeout=300)
        if code != 0:
            _state.update(backend="local", autorag="INIT_FAILED",
                          message=f"AutoRAG 초기화 실패 → 로컬 검색: {(err or '')[-160:]}")
            return
    # 이전 버전이 만든 설정에도 같은 기본값을 적용하고 명시적 선택은 유지한다.
    # 문서 본문 색인에 Everything을 함께 띄우면 Windows 재색인 때 exe가 잠긴다.
    settings = config.read_json(CFG, None)
    if settings is not None:
        ms = settings.get("minSync") or {}
        defaults_added = False
        if "everything" not in settings:
            settings["everything"] = False
            defaults_added = True
        if (ms.get("embedder") or {}).get("id") == EMBEDDER and "sparse" not in ms:
            ms["sparse"] = {"id": "none"}
            defaults_added = True
        if defaults_added:
            config.write_json(CFG, settings)
    with _lock:
        # 설정에서 로컬 → 자동으로 바꾸거나 초기화에 재시도했을 때도 갱신한다.
        if config.load_settings().get("retrieval_backend") == "local":
            return
        _state["autorag"] = "INITIALIZED"
    refresh(sync=True)


def _clean_hidden():
    """AutoRAG 가 latest/ 에 만드는 숨김 파일을 우리 파서가 읽지 않게 하는 자리.

    지우지는 않는다. 로컬 색인은 카탈로그에서 오고, AutoRAG 결과는 레코드에 없는
    파일을 버리므로 지금은 할 일이 없다.
    """
    return None


def _run_once():
    code, data, err = 1, None, ""
    for _ in range(24):
        code, data, err = _run(["lite", "refresh", "--config", str(CFG), "--json"], timeout=300)
        reason = (err or "") + (json.dumps(data, ensure_ascii=False) if data else "")
        if SYNC_BUSY in reason:
            time.sleep(5)
            continue
        break
    return code, data, err


def refresh(sync=False):
    if _state["autorag"] in ("NOT_CHECKED", "NOT_INSTALLED", "DISABLED", "INIT_FAILED"):
        return

    def work():
        global _refresh_again
        with _lock:
            if _state["refreshing"]:
                _refresh_again = True
                return
            _state["refreshing"] = True
        try:
            while True:
                _clean_hidden()
                code, data, err = _run_once()
                ok = code == 0 and bool(data) and bool(data.get("ok"))
                with _lock:
                    if _state["autorag"] == "DISABLED" or config.load_settings().get("retrieval_backend") == "local":
                        _state["refreshing"] = False
                        _refresh_again = False
                        return
                    _state["last_refresh"] = time.time()
                    if ok:
                        scanned = (data.get("counts") or {}).get("scanned", "?")
                        _state.update(backend="autorag", autorag="READY",
                                      message=f"AutoRAG 색인 최신 · {scanned}개 파일")
                        threading.Thread(target=_warm_resident, daemon=True).start()
                    else:
                        why = err or json.dumps(data, ensure_ascii=False)
                        _state.update(backend="local", autorag="REFRESH_FAILED",
                                      message=f"AutoRAG 갱신 실패 → 로컬 검색으로 계속: {why[-160:]}")
                    _clean_hidden()
                    if not _refresh_again:
                        _state["refreshing"] = False
                        return
                    _refresh_again = False
        except Exception:
            with _lock:
                _state["refreshing"] = False
                _refresh_again = False
            raise

    if sync:
        work()
    else:
        threading.Thread(target=work, daemon=True).start()


# ── 로컬 색인 ───────────────────────────────────────────
def reload_local():
    recs = vault.latest_records()
    with _lock:
        _records[:] = recs
        _state["indexed_at"] = time.time()
        _state["doc_count"] = len({r["doc_id"] for r in recs})


def on_vault_change():
    global _refresh_timer
    reload_local()
    if _refresh_timer is not None:
        _refresh_timer.cancel()
    _refresh_timer = threading.Timer(5.0, refresh)  # 파일이 여러 개 바뀌어도 갱신은 한 번
    _refresh_timer.daemon = True
    _refresh_timer.start()


vault.on_change(on_vault_change)


# ── 질의 ────────────────────────────────────────────────
_TIME = re.compile(r"(오전|오후|저녁|밤|아침)\s?(\d{1,2})\s?시")


def normalize_query(q):
    def fix(m):
        h = int(m.group(2))
        if m.group(1) in ("오후", "저녁", "밤") and h < 12:
            h += 12
        return f"{h}시"
    return _TIME.sub(fix, q or "")


def _local_hits(query, top_k, kinds):
    with _lock:
        recs = [r for r in _records if not kinds or r["kind"] in kinds]
    scored = []
    for idx, r in enumerate(recs):
        hay = r["text"] if r["key"].endswith(".md") else \
            f"{r['title']} {r.get('section') or ''} {r['text']}"
        cov = coverage(query, hay)
        if cov > 0:
            scored.append((cov, idx, r))
    scored.sort(key=lambda x: (-x[0], x[1]))
    return [{"source": r["key"], "score": cov, "content": r["text"],
             "method": "local-2gram", "_rec": r} for cov, _, r in scored[:top_k]]


# ── AutoRAG 상주 ────────────────────────────────────────
DAEMON = Path(__file__).with_name("autorag_daemon.mjs")
TAG = "@@AUTORAG@@"


class _Resident:
    """라이브러리와 색인을 한 번 읽어 둔 node 프로세스. 검색마다 CLI 를 새로 띄우지 않는다."""

    def __init__(self):
        self.proc = None
        self.embed = None
        self.lock = threading.Lock()      # 요청은 차례로
        self.waiting = {}
        self.ready = threading.Event()
        self.n = 0

    def alive(self):
        return self.proc is not None and self.proc.poll() is None

    def _library(self):
        head = _autorag_bin()
        if not head or len(head) < 2:
            return None, None
        lib = Path(head[1]).parent.parent / "index.js"      # dist/cli/index.js → dist/index.js
        return (head[0], lib) if lib.is_file() and DAEMON.is_file() else (None, None)

    def _embedder(self, flags):
        """임베딩 모델을 한 번 읽어 둔 서버. 30분 쉬면 스스로 내려간다. 이미 떠 있으면 그것을 쓴다."""
        if self.embed is not None and self.embed.poll() is None:
            return
        env = _env()
        exe = shutil.which("minsync", path=env.get("PATH"))
        if not exe:
            return
        self.embed = subprocess.Popen([exe, "serve", "--embedder", EMBEDDER, "--idle-timeout", "1800",
                                       "--quiet"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                      stderr=subprocess.DEVNULL, env=env, creationflags=flags)

    def start(self):
        node, lib = self._library()
        if not node:
            raise RuntimeError("node 또는 AutoRAG 라이브러리를 찾지 못함")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        self._embedder(flags)
        self.ready.clear()
        self.proc = subprocess.Popen([node, str(DAEMON), str(lib)], stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                     env=_env(), cwd=str(config.DATA_DIR), creationflags=flags)
        threading.Thread(target=self._reader, args=(self.proc,), daemon=True).start()
        if not self.ready.wait(60):
            self.stop()
            raise RuntimeError("AutoRAG 상주 프로세스가 60초 안에 준비되지 않음")

    def _reader(self, proc):
        for raw in proc.stdout:
            line = raw.decode("utf-8", errors="replace").strip()
            if not line.startswith(TAG):
                continue
            try:
                msg = json.loads(line[len(TAG):])
            except ValueError:
                continue
            if msg.get("ready"):
                self.ready.set()
                continue
            box = self.waiting.pop(msg.get("id"), None)
            if box:
                box[1] = msg
                box[0].set()

    def ask(self, op, timeout=30, **kw):
        with self.lock:
            if not self.alive():
                self.start()
            elif op == "retrieve":
                self._embedder(getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0)
            self.n += 1
            box = [threading.Event(), None]
            self.waiting[self.n] = box
            try:
                self.proc.stdin.write((json.dumps({"id": self.n, "op": op, **kw},
                                                  ensure_ascii=False) + "\n").encode("utf-8"))
                self.proc.stdin.flush()
            except OSError:
                self.stop()
                return None
            if not box[0].wait(timeout):
                self.waiting.pop(self.n, None)
                self.stop()                 # 다음 요청 때 새로 띄운다
                return None
            return box[1] if box[1] and box[1].get("ok") else None

    def stop(self, embedder=False):
        if embedder and self.embed is not None and self.embed.poll() is None:
            try:
                self.embed.kill()
            except OSError:
                pass
        p, self.proc = self.proc, None
        if p and p.poll() is None:
            try:
                p.kill()
            except OSError:
                pass


RESIDENT = _Resident()


def _resident_on():
    v = os.environ.get("AUTORAG_RESIDENT")
    if v is not None:
        return v.strip().lower() not in ("0", "false", "off", "")
    return config.load_settings().get("autorag_resident", True) is not False


def _warm_resident():
    """색인이 준비된 뒤: 켜 둔 프로세스가 새 색인을 읽게 하고, 첫 검사가 느리지 않게 한 번 검색한다."""
    if not _resident_on():
        _state.update(resident="off", resident_msg="")
        return
    try:
        if RESIDENT.alive():
            RESIDENT.ask("reload", timeout=30)
        ok = RESIDENT.ask("retrieve", timeout=120, query="규정", topK=1) is not None
        _state.update(resident="on" if ok else "failed",
                      resident_msg="" if ok else "상주 검색 응답 없음 → CLI 로 검색")
    except Exception as e:
        _state.update(resident="failed", resident_msg=f"상주 시작 실패 → CLI 로 검색: {e}")


def _resident_retrieve(query, top_k):
    if not _resident_on():
        return None
    try:
        return RESIDENT.ask("retrieve", timeout=60, query=query, topK=max(top_k, 3))
    except Exception as e:
        with _lock:
            _state.update(resident="failed", resident_msg=f"상주 검색 실패 → CLI: {e}")
        return None


def _autorag_hits(query, top_k, kinds):
    data = _resident_retrieve(query, top_k)
    code, err = 0, ""
    if data is None:
        code, data, err = _run(["lite", "retrieve", query, "--config", str(CFG),
                                "--top-k", str(max(top_k, 3)), "--json"], timeout=60)
    if code != 0 or not data or not data.get("ok"):
        why = err or (json.dumps(data, ensure_ascii=False) if data else "")
        with _lock:
            # 이번 검색만 로컬로 한다. 다음 검색은 다시 AutoRAG 로 시도한다
            _state["message"] = f"AutoRAG 검색 실패 → 이번 검색은 로컬: {why[-120:]}"
        return None
    with _lock:
        by_file = {}
        for r in _records:
            by_file.setdefault(Path(r["file"] or "").name, []).append(r)
    out = []
    for res in data.get("results") or []:
        if not isinstance(res, dict):
            continue
        base = re.split(r"[\\/]", str(res.get("source") or ""))[-1]
        recs = by_file.get(base)
        if not recs:
            continue
        meta = res.get("metadata") or {}
        lo = meta.get("lineNumber") or 0
        hi = meta.get("lineEnd") or 10 ** 9
        inside = [r for r in recs if r.get("line") is not None and lo <= r["line"] <= hi] or recs
        best = max(inside, key=lambda r: coverage(query, r["text"]))
        if kinds and best["kind"] not in kinds:
            continue
        out.append({"source": best["key"], "score": float(res.get("score") or 0),
                    "content": best["text"], "method": res.get("method") or "autorag",
                    "_rec": best})
    return out[:top_k]


def vault_map_for(hits):
    out = {}
    for h in hits:
        r = h["_rec"]
        contents = r["text"] if r["key"].endswith(".md") else f"{r['title']} · {r['text']}"
        out[h["source"]] = {"doc_id": r["evidence_id"], "contents": contents,
                            "metadata": {"policy_doc_id": r["doc_id"],
                                         "evidence_id": r["evidence_id"],
                                         "version_id": r["version"]}}
    return out


def search(query, top_k=3, kinds=None):
    t0 = time.time()
    query = normalize_query(query)
    with _lock:
        empty = not _records
    if empty:
        reload_local()
    hits, backend = None, "local"
    with _lock:
        use_autorag = _state["backend"] == "autorag" and not _state["refreshing"]
    if use_autorag:
        hits = _autorag_hits(query, top_k, kinds)
        if hits is not None:
            backend = "autorag"
    if hits is None:
        hits = _local_hits(query, top_k, kinds)
    return {"hits": hits, "vault_map": vault_map_for(hits), "backend": backend,
            "ms": int((time.time() - t0) * 1000)}


def record_for_key(key):
    with _lock:
        return next((r for r in _records if r["key"] == key), None)


def record_for_evidence(evidence_id):
    with _lock:
        return next((r for r in _records if r["evidence_id"] == evidence_id), None)
