"""로컬 HTTP 서버: 127.0.0.1 에서만 듣고, /api/ 는 X-Desk-Token 헤더로 막는다.

python backend/server.py [--port N] [--seed] [--no-autorag]
"""
import argparse
import json
import mimetypes
import os
import secrets
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))

import config  # noqa: E402
import extract  # noqa: E402
import files  # noqa: E402
import judge  # noqa: E402
import masker  # noqa: E402
import retrieval  # noqa: E402
import seed  # noqa: E402
import share  # noqa: E402
import vault  # noqa: E402

UI_DIR = config.PROJECT_DIR / "app" / "ui"
TOKEN = os.environ.get("DESK_TOKEN") or secrets.token_urlsafe(24)
STARTED = time.time()


# ── 상태 ────────────────────────────────────────────────
def status():
    s = config.load_settings()
    key = bool(config.qwen_api_key())
    acts = config.read_json(vault.ACTIVITY, [])[:12]
    acts = [{**a, "text": masker.restore(a.get("text") or "")} for a in acts]
    return {
        "counts": vault.counts(),
        "index": retrieval.status(),
        "model": {"ready": key and bool(s.get("qwen_base_url")), "key": key,
                  "base_url": s.get("qwen_base_url"), "model": s.get("qwen_model"),
                  "mode": s.get("qwen_response_mode")},
        "masking": {**masker.engine_status(), "stats": masker.stats()},
        "holds": len(masker.holds()),
        "post_cut_mode": s.get("post_cut_mode"),
        "data_dir": str(config.DATA_DIR),
        "activity": acts,
        "uptime": int(time.time() - STARTED),
        "jobs": jobs_status(),
    }


# ── 백그라운드 작업 ─────────────────────────────────────
JOBS_DIR = config.PRIVATE / "jobs"
JOBS_KEEP = 30
JOBS = {}                 # 진행 중인 작업 (메모리)
_jobs_lock = threading.Lock()
PUBLIC = ("id", "kind", "status", "step", "progress", "created", "finished", "title",
          "summary", "error", "seen", "origin")


class JobCancelled(BaseException):
    pass


def _job_public(j):
    return {k: j.get(k) for k in PUBLIC}


def _job_file(job_id):
    if not job_id or not all(c.isalnum() or c in "-_" for c in job_id):
        return None
    return JOBS_DIR / f"{job_id}.json"


def _job_save(j):
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    config.write_json(_job_file(j["id"]), j)
    old = sorted(JOBS_DIR.glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)[JOBS_KEEP:]
    for f in old:
        try:
            f.unlink()
        except OSError:
            pass


def _job_get(job_id):
    with _jobs_lock:
        if job_id in JOBS:
            return JOBS[job_id]
    f = _job_file(job_id)
    return config.read_json(f, None) if f and f.is_file() else None


def _job_run(j, mode):
    def progress(step, info):
        if j.get("_cancel"):
            raise JobCancelled()
        j["step"] = step
        j["progress"] = info
    end = {}
    try:
        res = judge.check(j["draft"], mode, progress=progress)
        if j.get("_cancel"):
            raise JobCancelled()
        end = dict(status="done", step="done", result=res, summary=res.get("summary") or {})
    except JobCancelled:
        end = dict(status="cancelled", step="cancelled")
    except Exception as e:
        traceback.print_exc()
        end = dict(status="error", step="error", error=f"{type(e).__name__}: {e}")
    # 파일에 먼저 적고 나서 끝난 상태를 보이게 한다(조회와 저장이 엇갈리지 않게)
    done = {k: v for k, v in j.items() if k != "_cancel"}
    done.update(end, finished=time.time())
    _job_save(done)
    with _jobs_lock:
        j.update(done)
        j.pop("_cancel", None)
        JOBS.pop(j["id"], None)


def job_start(body):
    if (body.get("kind") or "check") != "check":
        raise ValueError("지원하지 않는 작업이에요")
    draft = body.get("draft") or ""
    if not draft.strip():
        raise ValueError("검사할 글이 비어 있어요")
    mode = body.get("mode") or config.load_settings().get("judge_mode") or "claims"
    j = {"id": f"J{int(time.time() * 1000)}-{secrets.token_hex(3)}", "kind": "check",
         "status": "running", "step": "queued", "progress": {}, "created": time.time(),
         "finished": None, "title": draft.strip().splitlines()[0][:40], "summary": None,
         "error": None, "seen": False, "origin": body.get("origin") or "dashboard",
         "draft": draft, "result": None}
    with _jobs_lock:
        JOBS[j["id"]] = j
    threading.Thread(target=_job_run, args=(j, mode), daemon=True).start()
    return _job_public(j)


def job_list(limit=20):
    with _jobs_lock:
        items = {k: _job_public(v) for k, v in JOBS.items()}
    if JOBS_DIR.is_dir():
        for f in JOBS_DIR.glob("*.json"):
            j = config.read_json(f, None)
            if j and j.get("id") not in items:
                items[j["id"]] = _job_public(j)
    return sorted(items.values(), key=lambda x: x.get("created") or 0, reverse=True)[:limit]


def job_detail(job_id):
    j = _job_get(job_id)
    if not j:
        raise LookupError(job_id)
    return {**_job_public(j), "result": j.get("result"), "draft": j.get("draft")}


def job_action(job_id, action):
    j = _job_get(job_id)
    if not j:
        raise LookupError(job_id)
    if action == "cancel":
        if j["status"] == "running":
            j["_cancel"] = True
        return _job_public(j)
    if action == "seen":
        j["seen"] = True
        if j["status"] != "running":
            _job_save(j)
        return _job_public(j)
    if action == "delete":
        if j["status"] == "running":
            raise ValueError("검사 중인 작업은 먼저 멈춰 주세요")
        f = _job_file(job_id)
        if f and f.is_file():
            f.unlink()
        return {"ok": True}
    raise LookupError(action)


def jobs_status():
    lst = job_list(JOBS_KEEP + len(JOBS))
    return {"running": sum(j["status"] == "running" for j in lst),
            "unseen": sum(j["status"] != "running" and not j.get("seen") for j in lst)}


# ── 라우트 ──────────────────────────────────────────────
def _q1(q, name, default=None):
    v = q.get(name)
    return v[0] if v else default


def _doc_list(kind=None):
    cat = vault.catalog()
    hdb = vault.history_db()
    out = []
    for doc_id, d in cat.items():
        if kind and d.get("kind") != kind:
            continue
        vs = d.get("versions") or []
        if not vs:
            continue
        lv = vs[-1]
        orig = lv.get("original")
        out.append({
            "doc_id": doc_id, "title": masker.restore(d.get("title") or ""), "kind": d.get("kind"),
            "slug": d.get("slug"), "version": d.get("version"), "date": lv.get("date"),
            "original": orig, "original_name": Path(orig).name if orig else None,
            "masked": lv.get("masked_count", 0), "history": len(vs) - 1,
            "changes": len(hdb.get(doc_id) or []), "fmt": lv.get("fmt"),
            "latest_file": d.get("latest_file"),
            "older": [{"v": v.get("v"), "date": v.get("date"), "file": v.get("file"),
                       "masked": v.get("masked_count", 0), "dups": len(v.get("aliases") or [])}
                      for v in vs[:-1]],
            "dups": len(lv.get("aliases") or []),
        })
    out.sort(key=lambda x: x["date"] or "", reverse=True)
    return out


def _doc_detail(doc_id):
    d = vault.doc_detail(doc_id)
    d["title"] = masker.restore(d.get("title") or "")
    d["body_real"] = masker.restore(d.get("body") or "")
    d["history"] = [judge._restore_hist(h) for h in d.get("history") or []]
    rules = [r for r in vault.latest_records() if r.get("kind") == "rule"][:5]
    d["rules"] = [{"text": masker.restore(r.get("text") or ""), "date": r.get("date")} for r in rules]
    return d


def _settings(body):
    patch = {k: v for k, v in body.items() if k != "qwen_api_key"}
    out = config.save_settings(patch)
    if "mask_model_path" in patch:
        masker.reset_model()
    if "komask_path" in body:
        masker._komask["tried"] = False
    if "retrieval_backend" in body:
        threading.Thread(target=retrieval.init_autorag, daemon=True).start()
    return out


def route(method, path, q, body):
    p = path.rstrip("/") or "/"
    post = method == "POST"

    if p == "/api/health":
        return {"ok": True}
    if p == "/api/status":
        return status()
    if p == "/api/jobs":
        if post:
            return job_start(body)
        return job_list(int(_q1(q, "limit", 20)))
    if p.startswith("/api/jobs/"):
        parts = p.split("/")[3:]
        if len(parts) == 1 and not post:
            return job_detail(parts[0])
        if len(parts) == 2 and post:
            return job_action(parts[0], parts[1])
        raise LookupError(path)
    if post and p == "/api/check":
        out = judge.check(body.get("draft", ""), body.get("mode", "claims"))
        out["session_id"] = body.get("session_id")
        return out
    if post and p == "/api/mask" and body.get("preview"):
        return {"spans": [{"kind": f["kind"], "hold": f["hold"]}
                          for f in masker.detect(body.get("text", ""))]}
    if post and p == "/api/mask":
        m = masker.mask(body.get("text", ""), source=body.get("source", "가명으로 복사"),
                        register_hold=body.get("hold", True))
        return {**m, "check": masker.outbound_check(m["masked"])}
    if post and p == "/api/related":
        return judge.related(body["text"], int(body.get("top_k", 6)))
    if post and p == "/api/ask":
        return judge.ask(body["question"], int(body.get("top_k", 6)))
    if p == "/api/rules":
        if post:
            r = vault.add_rule(body.get("text", ""))
            retrieval.reload_local()
            return r
        out = []
        for doc_id, d in vault.catalog().items():
            if d.get("kind") != "rule":
                continue
            lv = (d.get("versions") or [{}])[-1]
            out.append({"doc_id": doc_id, "text": masker.restore(lv.get("body") or ""),
                        "date": lv.get("date"), "file": d.get("latest_file")})
        return out
    if p == "/api/docs":
        return _doc_list(_q1(q, "kind"))
    if p.startswith("/api/docs/"):
        return _doc_detail(p.split("/", 3)[3])
    if post and p == "/api/extract":
        fp = Path(body["path"])
        if not fp.is_file():
            raise ValueError("파일을 찾지 못했어요")
        try:
            ex = extract.extract(fp)
        except extract.Unsupported as e:
            raise ValueError(str(e))
        return {"name": fp.name, "title": ex["title"], "text": (ex["text"] or "")[:20000]}
    if post and p == "/api/ingest":
        return [vault.ingest_file(x) for x in body.get("paths", [])]
    if p == "/api/holds":
        return masker.holds(_q1(q, "status", "open"))
    if post and p.startswith("/api/holds/"):
        return masker.resolve_hold(p.split("/", 3)[3], body.get("decision", "later"),
                                   body.get("remember", True))
    if p == "/api/share/summary":
        return share.summary(body.get("include") if post else None)
    if p == "/api/share/mcp":
        return share.mcp_config()
    if p == "/api/settings":
        return _settings(body) if post else config.load_settings()
    if post and p == "/api/runtime-key":
        key = body.get("key")
        if key:
            os.environ["QWEN_API_KEY"] = key
        else:
            os.environ.pop("QWEN_API_KEY", None)
        return {"ok": True}
    if post and p == "/api/reindex":
        retrieval.reload_local()
        retrieval.refresh()
        return retrieval.status()
    if post and p == "/api/seed":
        return seed.load(str(seed.seed_dir()))
    if p == "/api/files/sources":
        return files.sources()
    if p == "/api/files/list":
        return files.listdir(q["path"][0])
    if p == "/api/files/preview":
        return files.preview(q["path"][0])
    if post and p == "/api/organize/plan":
        return files.plan(body["folder"], body.get("dest"), body.get("by", "type"))
    if post and p == "/api/organize/apply":
        return files.apply(body["plan"])
    if post and p == "/api/organize/undo":
        return files.undo(body.get("id"))
    if p == "/api/organize/log":
        return files.move_log()
    raise LookupError(path)


# ── HTTP ────────────────────────────────────────────────
class Handler(BaseHTTPRequestHandler):
    server_version = "DeskAssistant/1.0"
    sys_version = ""

    def log_message(self, *a):
        pass

    def _send(self, code, data, ctype):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def _json(self, code, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                   "application/json; charset=utf-8")

    def _static(self, path):
        rel = path.lstrip("/") or "index.html"
        root = UI_DIR.resolve()
        fp = (root / rel).resolve()
        try:
            fp.relative_to(root)
            inside = True
        except ValueError:
            inside = False
        if not inside or not fp.is_file():
            return self._send(404, b"not found", "text/plain")
        ctype = mimetypes.guess_type(fp.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript"):
            ctype += "; charset=utf-8"
        self._send(200, fp.read_bytes(), ctype)

    def _handle(self, method):
        host = (self.headers.get("Host") or "").split(":")[0]
        if host not in ("127.0.0.1", "localhost"):
            return self._json(403, {"error": "host"})
        u = urlsplit(self.path)
        path = u.path
        if not path.startswith("/api/"):
            return self._static(path)
        if path != "/api/health" and self.headers.get("X-Desk-Token") != TOKEN:
            return self._json(401, {"error": "token"})
        body = {}
        if method == "POST":
            n = int(self.headers.get("Content-Length") or 0)
            if n > 0:
                raw = self.rfile.read(n)
                try:
                    body = json.loads(raw.decode("utf-8"))
                except json.JSONDecodeError:
                    return self._json(400, {"error": "bad json"})
        q = parse_qs(u.query)
        try:
            out = route(method, path, q, body)
        except LookupError as e:
            return self._json(404, {"error": f"없는 주소: {e}"})
        except PermissionError as e:
            return self._json(403, {"error": str(e)})
        except ValueError as e:
            return self._json(400, {"error": str(e)})
        except Exception as e:
            traceback.print_exc()
            return self._json(500, {"error": f"{type(e).__name__}: {e}"})
        self._json(200, out)

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=int(os.environ.get("DESK_PORT") or 8770))
    ap.add_argument("--seed", action="store_true")
    ap.add_argument("--no-autorag", action="store_true")
    a = ap.parse_args(argv)
    if a.no_autorag:
        os.environ["RETRIEVAL_BACKEND"] = "local"
        retrieval.init_autorag()
    if a.seed and not vault.catalog():
        seed.load(str(seed.seed_dir()))
    retrieval.reload_local()
    if not a.no_autorag:
        threading.Thread(target=retrieval.init_autorag, daemon=True).start()
    vault.start_watcher()
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print(json.dumps({"ready": True, "port": srv.server_port, "data_dir": str(config.DATA_DIR),
                      "token_from_env": bool(os.environ.get("DESK_TOKEN"))}, ensure_ascii=False),
          flush=True)
    if not os.environ.get("DESK_TOKEN"):
        print(f"DESK_TOKEN={TOKEN}", flush=True)
        print(f"브라우저로 열기: http://127.0.0.1:{srv.server_port}/index.html?token={TOKEN}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
