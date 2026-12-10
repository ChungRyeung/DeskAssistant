"""읽기 전용 MCP 서버 (stdio, 한 줄에 JSON-RPC 2.0 메시지 하나).

latest/ 의 원문을 대응표로 가려서 검색·읽기·목록으로 내준다. 쓰는 도구는 없다.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import config  # noqa: E402
import masker  # noqa: E402
import retrieval  # noqa: E402
import share  # noqa: E402

CLIENT = {"name": "MCP 클라이언트"}

TOOLS = [
    {"name": "search_latest",
     "description": "가명 처리된 최신 문서에서 검색한다. 예전 판은 검색하지 않는다.",
     "inputSchema": {"type": "object",
                     "properties": {"query": {"type": "string"},
                                    "top_k": {"type": "integer", "default": 5}},
                     "required": ["query"]}},
    {"name": "read_document",
     "description": "최신 폴더의 문서 하나를 읽는다. name 은 list_documents 가 돌려준 이름.",
     "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}},
                     "required": ["name"]}},
    {"name": "list_documents",
     "description": "최신 폴더의 문서 목록.",
     "inputSchema": {"type": "object", "properties": {}}},
]


def _safe_path(name):
    root = config.LATEST.resolve()
    try:
        p = (root / name).resolve()
        p.relative_to(root)
    except (ValueError, OSError, RuntimeError):
        return None
    return p if p.is_file() and not p.name.startswith(".") else None


def _mask(text):
    """latest 는 원문이므로 내보내기 전에 대응표로 가린다."""
    text = text or ""
    return masker.mask(text, register_hold=False)["masked"] if text.strip() else text


def _doc_names():
    """가린 문서 이름 → latest 기준 상대 경로."""
    root = config.LATEST
    rels = sorted(p.relative_to(root).as_posix() for p in root.rglob("*.md")
                  if p.is_file() and not p.name.startswith("."))
    return {_mask(r): r for r in rels}


def call(name, args):
    if name == "search_latest":
        q = args.get("query") or ""
        sr = retrieval.search(q, int(args.get("top_k") or 5))
        out = []
        for h in sr["hits"]:
            r = h["_rec"]
            out.append({"document": _mask(Path(r.get("file") or "").name), "title": _mask(r.get("title")),
                        "date": r.get("date"), "evidence_id": r.get("evidence_id"),
                        "text": _mask(r.get("text")), "score": round(float(h.get("score") or 0), 3)})
        share.log_access(CLIENT["name"], "검색", q[:40])
        return json.dumps(out, ensure_ascii=False, indent=1)
    if name == "read_document":
        nm = args.get("name") or ""
        p = _safe_path(_doc_names().get(nm, nm))
        share.log_access(CLIENT["name"], "읽음", Path(nm).name)
        if not p:
            return "최신 폴더 밖이거나 없는 문서예요."
        return _mask(p.read_text(encoding="utf-8"))
    if name == "list_documents":
        share.log_access(CLIENT["name"], "목록", "latest")
        return "\n".join(sorted(_doc_names()))
    raise ValueError(f"unknown tool {name}")


def handle(msg):
    mid = msg.get("id")
    method = msg.get("method")
    try:
        if method == "initialize":
            params = msg.get("params") or {}
            cname = (params.get("clientInfo") or {}).get("name")
            if cname:
                CLIENT["name"] = cname
            result = {"protocolVersion": params.get("protocolVersion") or "2024-11-05",
                      "capabilities": {"tools": {}},
                      "serverInfo": {"name": "deskassistant-readonly", "version": "1.0.0"}}
        elif method == "tools/list":
            result = {"tools": TOOLS}
        elif method == "tools/call":
            params = msg.get("params") or {}
            text = call(params.get("name"), params.get("arguments") or {})
            result = {"content": [{"type": "text", "text": text}]}
        elif method == "ping":
            result = {}
        else:
            if mid is None:
                return None
            return {"jsonrpc": "2.0", "id": mid,
                    "error": {"code": -32601, "message": f"method not found: {method}"}}
    except Exception as e:
        if mid is None:
            return None
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32000, "message": str(e)}}
    if mid is None:
        return None
    return {"jsonrpc": "2.0", "id": mid, "result": result}


def main():
    retrieval.reload_local()
    out = open(sys.stdout.fileno(), "w", encoding="utf-8", closefd=False)
    for line in open(sys.stdin.fileno(), encoding="utf-8", closefd=False):
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if not isinstance(msg, dict):
            continue
        resp = handle(msg)
        if resp is not None:
            out.write(json.dumps(resp, ensure_ascii=False) + "\n")
            out.flush()


if __name__ == "__main__":
    main()
