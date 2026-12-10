"""평소 쓰는 AI 와 안전한 기억 공유: 가명 요약, MCP 설정, 조회 기록."""
import json
import shutil
import sys
import time

import config
import masker
import vault

MCP_LOG = config.PRIVATE / "mcp-log.json"


def _mmdd(date):
    d = str(date or "")
    return f"{d[5:7]}/{d[8:10]}" if len(d) >= 10 else d


def summary(include=None, scope="all"):
    inc = {"latest": True, "reason": True, "source": True, "old": False, **(include or {})}
    lines = [f"[내 자료 최신 기준 · {time.strftime('%m월 %d일')}]"]
    items = 0
    hdb = vault.history_db()
    cat = list(vault.catalog().items())

    def latest_date(d):
        vs = d.get("versions") or []
        return (vs[-1].get("date") if vs else "") or ""
    cat.sort(key=lambda kv: latest_date(kv[1]), reverse=True)
    for doc_id, d in cat:
        vs = d.get("versions") or []
        if not vs or d.get("kind") == "chat":
            continue
        L = vs[-1]
        if d.get("kind") == "rule":
            if not inc["latest"]:
                continue
            text = L.get("body") or ""
            lines.append(f"- {text}")
            if inc["source"]:
                lines.append(f"  ({_mmdd(L.get('date'))} 한 줄 규칙)")
            items += 1
            continue
        for h in hdb.get(doc_id) or []:
            if h.get("current_version") != f"v{L.get('v')}" or not h.get("new_rule"):
                continue
            meta = [f"{_mmdd(h.get('effective_date'))} 변경"]
            if inc["reason"]:
                meta.append(h.get("reason") or "이유는 기록에 없음")
            if inc["source"]:
                meta.append(f"{d.get('slug')}.md")
            if inc["old"] and h.get("previous_rule"):
                meta.append(f"예전: {h['previous_rule']}")
            lines.append(f"- {h['new_rule']}")
            lines.append("  (" + " · ".join(meta) + ")")
            items += 1
    lines.append("※ 이름·연락처는 가명입니다. 기록에 없는 내용은 추측하지 마세요.")
    # 원문으로 만든 뒤 가린다. 안전 재검사를 통과하지 못하면 글을 돌려주지 않는다
    text = masker.mask("\n".join(lines), register_hold=False)["masked"]
    check = masker.outbound_check(text)
    if not check.get("ok"):
        return {"text": None, "chars": 0, "items": items, "check": check}
    return {"text": text, "chars": len(text), "items": items, "check": check}


def mcp_config():
    s = config.load_settings()
    entry = {"command": sys.executable or "python",
             "args": [str(config.BACKEND_DIR / "mcp_server.py")],
             "env": {"DESK_DATA_DIR": str(config.DATA_DIR)}}
    engine = "builtin"
    found = shutil.which(s.get("autorag_mcp_cmd") or "autorag-mcp")
    acfg = config.AUTORAG_DIR / "config.json"
    if found and acfg.exists():
        entry = {"command": found, "args": [],
                 "env": {"AUTORAG_CONFIG": str(acfg), "AUTORAG_MCP_READ_ONLY": "1"}}
        engine = "autorag-mcp"
    cfg = {"mcpServers": {"deskassistant": entry}}
    cc = "claude mcp add --transport stdio --scope user deskassistant"
    for k, v in entry["env"].items():
        cc += f" --env {k}={v}"
    cc += f' -- "{entry["command"]}"'
    for a in entry["args"]:
        cc += f' "{a}"'
    return {"engine": engine, "folder": str(config.LATEST), "doc_count": vault.counts()["latest"],
            "json": json.dumps(cfg, ensure_ascii=False, indent=2), "claude_code": cc.rstrip(),
            "cursor_path": "~/.cursor/mcp.json", "log": config.read_json(MCP_LOG, [])[:20],
            "blocked": ["원본 파일", "실명·연락처", "이력 폴더", "보류함에 있는 항목"]}


def log_access(client, action, target):
    log = config.read_json(MCP_LOG, [])
    log.insert(0, {"t": time.time(), "client": client, "action": action, "target": target})
    config.write_json(MCP_LOG, log[:100])
