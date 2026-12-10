"""경로·데이터 폴더·설정 읽고 쓰기·JSON 도우미.

모든 경로는 import 때 한 번 정한다. 시험은 import 전에 DESK_DATA_DIR 을 바꿔
임시 폴더를 쓴다.
"""
import copy
import json
import os
import threading
from pathlib import Path

# ── 경로 ────────────────────────────────────────────────
BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BACKEND_DIR.parent

DATA_DIR = Path(
    os.environ.get("DESK_DATA_DIR") or (Path.home() / "DeskAssistant")
).resolve()
INBOX = DATA_DIR / "inbox"
LATEST = DATA_DIR / "latest"
RULES = LATEST / "rules"
HISTORY = DATA_DIR / "history"
PRIVATE = DATA_DIR / "private"
AUTORAG_DIR = DATA_DIR / ".autorag"  # 검색 모듈이 초기화 때 만든다
SETTINGS_FILE = PRIVATE / "settings.json"

for _d in (INBOX, LATEST, RULES, HISTORY, PRIVATE):
    _d.mkdir(parents=True, exist_ok=True)

# ── 설정 기본값 ─────────────────────────────────────────
DEFAULT_SETTINGS = {
    # 검색
    "retrieval_backend": os.environ.get("RETRIEVAL_BACKEND") or "auto",
    "autorag_cmd": os.environ.get("AUTORAG_CMD") or "autorag",
    "autorag_mcp_cmd": os.environ.get("AUTORAG_MCP_CMD") or "autorag-mcp",
    "post_cut_mode": os.environ.get("AUTORAG_POST_CUT") or "lexical_gate",
    # 판정 모델
    "qwen_base_url": os.environ.get("QWEN_BASE_URL") or "",
    "qwen_model": os.environ.get("QWEN_MODEL") or "",
    "qwen_response_mode": "json_schema",
    # 마스킹
    "komask_path": os.environ.get("KOMASK_PATH") or "",
    # 파일 관리자
    "sources": [],
    "file_change_permission": "ask",
    # 액션 링
    "ring": {
        "hotkey": "Control+Alt+K",
        "hotkey_check": "Control+Alt+J",
        "hotkey_ask": "Control+Alt+Space",
        "size": "보통",
        "position": "cursor",
        "labels": "hover",
        "number_keys": True,
        "close_on_blur": True,
        "show_pii_count": True,
        "result_near_cursor": True,
        "bubbles": ["check", "related", "rule", "share", "pseudo_copy",
                    "hold", "history", "ask"],
    },
    # 화면
    "theme": "light",
}

# 비어 있지 않으면 load_settings 가 마지막에 덮어쓰는 환경변수
_ENV_OVERRIDES = (
    ("QWEN_BASE_URL", "qwen_base_url"),
    ("QWEN_MODEL", "qwen_model"),
    ("AUTORAG_POST_CUT", "post_cut_mode"),
    ("RETRIEVAL_BACKEND", "retrieval_backend"),
)

_lock = threading.RLock()


def _merge_one_level(base, patch):
    """dict 끼리는 한 단계만 덮어쓰고, 나머지는 통째로 바꾼다."""
    for k, v in patch.items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            base[k].update(v)
        else:
            base[k] = v
    return base


def load_settings():
    with _lock:
        stored = read_json(SETTINGS_FILE, {})
        if not isinstance(stored, dict):
            stored = {}
        merged = copy.deepcopy(DEFAULT_SETTINGS)
        _merge_one_level(merged, copy.deepcopy(stored))
        for env, key in _ENV_OVERRIDES:
            val = os.environ.get(env)
            if val:
                merged[key] = val
        return merged


def save_settings(patch):
    with _lock:
        cur = load_settings()
        _merge_one_level(cur, copy.deepcopy(patch or {}))
        SETTINGS_FILE.write_text(
            json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return cur


def qwen_api_key():
    """판정 모델 키. 환경변수에서만 읽고 파일에는 쓰지 않는다."""
    return os.environ.get("QWEN_API_KEY") or None


# ── JSON 도우미 ─────────────────────────────────────────
def read_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def write_json(path, data):
    path = Path(path)
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)
