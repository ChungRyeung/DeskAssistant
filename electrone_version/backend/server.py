"""로컬 HTTP 서버: 127.0.0.1 에서만 듣고, /api/ 는 X-Desk-Token 헤더로 막는다.

흐름은 앱 > 검열 > Qwen. 이 서버 안에서는 원문을 쓰고, Qwen·외부로 나가는 글만
보내기 직전에 가린다(judge·share·mcp_server 가 masker.Outbound 를 쓴다).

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
import sources  # noqa: E402
import vault  # noqa: E402

UI_DIR = config.PROJECT_DIR / "app" / "ui"
FONT_DIR = config.PROJECT_DIR / "Pretendard-1.3.9"
JOBS = {}
_jobs_lock = threading.Lock()
TOKEN = os.environ.get("DESK_TOKEN") or secrets.token_urlsafe(24)
STARTED = time.time()


# ── 상태 ────────────────────────────────────────────────
def status():
    s = config.load_settings()
    key = bool(config.qwen_api_key())
    acts = config.read_json(vault.ACTIVITY, [])[:12]
    return {
        "counts": vault.counts(),
        "index": retrieval.status(),
        "model": {"ready": key and bool(s.get("qwen_base_url")), "key": key,
                  "base_url": s.get("qwen_base_url"), "model": s.get("qwen_model"),
                  "mode": s.get("qwen_response_mode")},
        "masking": {**masker.engine_status(), "stats": masker.stats(), "when": "보내기 직전"},
        "holds": len(masker.holds()),
        "post_cut_mode": s.get("post_cut_mode"),
        "data_dir": str(config.DATA_DIR),
        "sync": sources.sync_state(),
        "activity": acts,
        "uptime": int(time.time() - STARTED),
        "flow": "앱 > 검열 > Qwen",
    }


def _run_job(job_id, fn):
    try:
        out = fn()
        with _jobs_lock:
            JOBS[job_id].update(status="done", result=out, finished=time.time(),
                                summary=(out or {}).get("summary"))
    except Exception as e:
        traceback.print_exc()
        with _jobs_lock:
            JOBS[job_id].update(status="error", error=f"{type(e).__name__}: {e}", finished=time.time())


def start_job(kind, fn, origin="main", title=""):
    job_id = secrets.token_hex(6)
    with _jobs_lock:
        JOBS[job_id] = {"id": job_id, "kind": kind, "origin": origin, "title": title[:40],
                        "status": "running", "started": time.time(), "seen": False}
        if len(JOBS) > 60:
            for k in sorted(JOBS, key=lambda k: JOBS[k]["started"])[:len(JOBS) - 60]:
                JOBS.pop(k, None)
    threading.Thread(target=_run_job, args=(job_id, fn), daemon=True).start()
    return {"id": job_id, "status": "running"}


def _mask_preview(text):
    spans = masker.detect(text or "")
    groups = {}
    for f in spans:
        g = "보류" if f["hold"] else masker.STAT_GROUP.get(f["kind"], "기타")
        groups[g] = groups.get(g, 0) + 1
    return {"count": len(spans), "groups": groups, "engine": masker.engine_status()["engine"],
            "spans": [{"start": f["start"], "end": f["end"], "kind": f["kind"],
                       "label": masker.KIND_LABEL.get(f["kind"], f["kind"]), "hold": f["hold"]}
                      for f in spans]}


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
            "doc_id": doc_id, "title": d.get("title") or "", "kind": d.get("kind"),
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


def _doc_detail(doc_id, masked=False):
    d = vault.doc_detail(doc_id)
    d["title"] = masker.restore(d.get("title") or "")
    d["body_real"] = masker.restore(d.get("body") or "")
    if masked:
        pv = masker.preview_mask(d["body_real"])
        d["body_masked"] = pv["masked"]
        d["masked_pairs"] = [{"token": x["token"], "real": x["real"], "hold": x["hold"]} for x in pv["spans"]]
    d["history"] = [judge._restore_hist(h) for h in d.get("history") or []]
    rules = [r for r in vault.latest_records() if r.get("kind") == "rule"][:5]
    d["rules"] = [{"text": r.get("text") or "", "date": r.get("date")} for r in rules]
    return d


def _settings(body):
    patch = {k: v for k, v in body.items() if k != "qwen_api_key"}
    if isinstance(patch.get("sources"), list):
        patch["sources"] = [x for x in patch["sources"] if not sources.check_source(x) or not Path(x).exists()]
    out = config.save_settings(patch)
    if any(k in body for k in ("mask_model_dir", "mask_model_enabled", "mask_threads")):
        def reload():
            if masker.load_model(background=False):
                vault.recount_pii()
                vault.prewarm()
        threading.Thread(target=reload, daemon=True).start()
    if "retrieval_backend" in body:
        threading.Thread(target=retrieval.init_autorag, daemon=True).start()
    if "sources" in body:
        threading.Thread(target=sources.sync, daemon=True).start()
    return out


def route(method, path, q, body):
    p = path.rstrip("/") or "/"
    post = method == "POST"

    if p == "/api/health":
        return {"ok": True}
    if p == "/api/status":
        return status()
    if post and p == "/api/check":
        draft, mode, origin = body.get("draft", ""), body.get("mode", "claims"), body.get("origin", "main")
        if body.get("async"):
            return start_job("check", lambda: judge.check(draft, mode, origin), origin, draft)
        out = judge.check(draft, mode, origin)
        out["session_id"] = body.get("session_id")
        return out
    if p == "/api/checks":
        return judge.recent_checks(int(_q1(q, "limit", 10)))
    if p == "/api/jobs":
        with _jobs_lock:
            items = sorted(JOBS.values(), key=lambda j: -j["started"])[:int(_q1(q, "limit", 10))]
            return [{k: v for k, v in j.items() if k != "result"} for j in items]
    if p.startswith("/api/jobs/"):
        jid = p.split("/", 3)[3]
        with _jobs_lock:
            j = JOBS.get(jid)
            if j is None:
                raise LookupError(p)
            if post:
                j["seen"] = True
            return dict(j)
    if post and p == "/api/mask" and body.get("preview"):
        return _mask_preview(body.get("text", ""))
    if post and p == "/api/mask":
        m = masker.mask(body.get("text", ""), source=body.get("source", "가명으로 복사"),
                        register_hold=body.get("hold", True))
        return {**m, "check": masker.outbound_check(m["masked"])}
    if post and p == "/api/related":
        return judge.related(body["text"], int(body.get("top_k", 6)))
    if post and p == "/api/ask":
        return judge.ask(body["question"], int(body.get("top_k", 6)))
    if post and p == "/api/assist":
        return judge.assist(body.get("kind"), body.get("text", ""), body.get("option"))
    if p == "/api/ring/defaults":
        return config.ring_defaults()
    if post and p == "/api/history":
        rel = judge.related(body.get("text", ""), int(body.get("top_k", 6)))
        rel["items"] = [it for it in rel["items"] if it.get("has_history")] or rel["items"][:3]
        return rel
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
        return _doc_detail(p.split("/", 3)[3], masked=_q1(q, "masked") == "1")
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
    if p == "/api/masking":
        return {**masker.engine_status(), "stats": masker.stats(),
                "thresholds": __import__("maskmodel").thresholds()}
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
        out = seed.load_examples()
        threading.Thread(target=sources.sync, daemon=True).start()
        return out
    if p == "/api/files/sources":
        return files.sources()
    if p == "/api/files/indexed":
        return sources.overview()
    if p == "/api/places":
        return sources.places()
    if post and p == "/api/files/sync":
        return {"added": sources.sync()}
    if post and p == "/api/sources/add":
        cur = list(config.load_settings().get("sources") or [])
        path = str(Path(body["path"]).resolve())
        why = sources.check_source(path)
        if why:
            raise ValueError(why)
        if path not in cur:
            cur.append(path)
        return _settings({"sources": cur})
    if post and p == "/api/sources/remove":
        target = body.get("path") or ""
        norm = lambda x: os.path.normcase(os.path.abspath(x)).rstrip("\\/")
        cur = [x for x in (config.load_settings().get("sources") or []) if norm(x) != norm(target)]
        out = _settings({"sources": cur})
        sources.forget(target)   # 다시 연결하면 처음부터 다시 읽게
        removed = vault.remove_docs_from([target], keep_roots=cur) if body.get("purge", True) else 0
        vault.log_activity("sync", f"‘{Path(target).name or target}’ 폴더 연결을 끊었어요"
                                   f"{f' · 검색에서 뺀 문서 {removed}개 (원본 파일은 그대로)' if removed else ''}")
        return {**out, "removed": removed}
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
        if rel.startswith("pretendard/"):
            rel, root = rel[len("pretendard/"):], FONT_DIR.resolve()
        fp = (root / rel).resolve()
        try:
            fp.relative_to(root)
            inside = True
        except ValueError:
            inside = False
        if not inside or not fp.is_file():
            return self._send(404, b"not found", "text/plain")
        ctype = mimetypes.guess_type(fp.name)[0] or (
            "font/woff2" if fp.suffix == ".woff2" else "application/octet-stream")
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
    import maskmodel
    maskmodel.use_disk_cache(config.PRIVATE / "mask-cache.json")
    vault.start_prewarm_loop()

    def boot_mask():
        if masker.load_model(background=False):
            n = vault.recount_pii()
            if n:
                vault.log_activity("mask", f"마스킹 모델 준비 · 가릴 정보 {n}개 판 다시 셈")
            vault.prewarm()  # 검색 조각을 미리 훑어 둔다 (한 번 훑은 조각은 디스크 캐시에 남는다)
    threading.Thread(target=boot_mask, daemon=True).start()
    vault.migrate_plain()
    sources.cleanup_bad_sources()
    if a.seed and not vault.catalog():
        seed.load_examples()
    retrieval.reload_local()
    if not a.no_autorag:
        threading.Thread(target=retrieval.init_autorag, daemon=True).start()
    vault.start_watcher()
    sources.start_sync_loop()
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print(json.dumps({"ready": True, "port": a.port, "data_dir": str(config.DATA_DIR),
                      "token_from_env": bool(os.environ.get("DESK_TOKEN"))}, ensure_ascii=False),
          flush=True)
    if not os.environ.get("DESK_TOKEN"):
        print(f"DESK_TOKEN={TOKEN}", flush=True)
        print(f"브라우저로 열기: http://127.0.0.1:{a.port}/index.html?token={TOKEN}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
