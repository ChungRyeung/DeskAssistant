"""경로·데이터 폴더·설정 읽고 쓰기·JSON 도우미.

모든 경로는 import 때 한 번 정한다. 시험은 import 전에 DESK_DATA_DIR 을 바꿔
임시 폴더를 쓴다.

흐름은 앱 > 검열 > Qwen 이다. 내 PC 안(저장·색인·검색·화면)은 원문 그대로 쓰고,
Qwen·외부 AI로 나가는 글만 보내기 직전에 가린다(masker.outbound).
"""
import copy
import json
import os
import threading
from pathlib import Path

# ── 경로 ────────────────────────────────────────────────
BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BACKEND_DIR.parent          # 저장소 뿌리 (app/, backend/, mask_model/, eval/)


def _load_dotenv(path):
    """KEY=VALUE 줄만 읽는 작은 .env 읽기. 이미 있는 환경변수는 덮지 않는다."""
    try:
        lines = Path(path).read_text(encoding="utf-8-sig").splitlines()
    except OSError:
        return
    for ln in lines:
        ln = ln.strip()
        if not ln or ln.startswith("#") or "=" not in ln:
            continue
        k, _, v = ln.partition("=")
        k, v = k.strip(), v.strip().strip('"').strip("'")
        if k and v and not os.environ.get(k):
            os.environ[k] = v


if not os.environ.get("DESK_NO_DOTENV"):
    _load_dotenv(PROJECT_DIR / ".env")


DEFAULT_MASK_MODEL_DIR = str(PROJECT_DIR / "mask_model" / "model_onnx")
DEFAULT_QWEN_BASE_URL = ("https://ws-xy0x6eo72e8uuer8.ap-southeast-1.maas.aliyuncs.com"
                         "/compatible-mode/v1")
DEFAULT_QWEN_MODEL = "qwen3.8-flash"
EXAMPLE_DIRS = [PROJECT_DIR / "eval" / "live" / "내 문서", PROJECT_DIR / "eval" / "demo" / "내 문서"]

DATA_DIR = Path(
    os.environ.get("DESK_DATA_DIR") or (Path.home() / "DeskAssistant" / "data")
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
    "autorag_cmd": os.environ.get("AUTORAG_CMD") or "autorag",   # 'autorag' 이면 node_modules 의 @autorag/librarian 을 먼저 쓴다
    "autorag_mcp_cmd": os.environ.get("AUTORAG_MCP_CMD") or "autorag-mcp",
    "post_cut_mode": os.environ.get("AUTORAG_POST_CUT") or "lexical_gate",
    # 판정 모델
    "qwen_base_url": os.environ.get("QWEN_BASE_URL") or DEFAULT_QWEN_BASE_URL,
    "qwen_model": os.environ.get("QWEN_MODEL") or DEFAULT_QWEN_MODEL,
    "qwen_response_mode": "json_schema",
    # 마스킹 (보내기 직전에만 쓴다)
    "mask_model_dir": os.environ.get("MASK_MODEL_DIR") or DEFAULT_MASK_MODEL_DIR,
    "mask_model_enabled": (os.environ.get("MASK_MODEL_ENABLED") or "1").strip().lower()
    not in ("0", "false", "off", "no"),
    "mask_threads": int(os.environ.get("MASK_THREADS") or 4),
    # 파일 관리자
    "sources": [],
    "file_change_permission": "ask",
    # 액션 링
    "ring": {
        "hotkey": "Control+Alt+K",
        "hotkey_check": "Control+Alt+J",
        "hotkey_ask": "Control+Alt+Space",
        "hotkey_dashboard": "",
        "hold_to_show": False,
        "size": "보통",
        "position": "cursor",
        "labels": "hover",
        "shade": 0.0,
        "number_keys": True,
        "close_on_blur": True,
        "show_pii_count": True,
        "result_near_cursor": True,
        "per_app": True,
        "layouts": None,   # None 이면 RING_LAYOUTS 기본값
    },
    # 화면
    "theme": "light",
}

def _slot(action, name=None, icon=None, **param):
    return {"action": action, "name": name, "icon": icon, **param}


# 액션 링 기본 배치. 앱별 배치는 앞 창의 프로세스 이름(match)으로 고른다
RING_LAYOUTS = [
    {"id": "default", "name": "모든 앱 · 기본", "match": [], "slots": [
        _slot("check"), _slot("related"), _slot("rule"), _slot("share"),
        _slot("pseudo_copy"), _slot("hold"), _slot("history"), _slot("ask")]},
    {"id": "slides", "name": "발표 자료 편집기", "match": ["POWERPNT", "Keynote"], "slots": [
        _slot("check"), _slot("related"), _slot("speaker_notes"), _slot("footnote"),
        _slot("pseudo_copy"), _slot("hold"), _slot("history"), _slot("ask")]},
    {"id": "docs", "name": "문서 편집기", "match": ["WINWORD", "Hwp", "notepad", "Notion", "Obsidian"], "slots": [
        _slot("check"), _slot("related"), _slot("rule"), _slot("footnote"),
        _slot("rewrite"), _slot("pseudo_copy"), _slot("history"), _slot("ask")]},
    {"id": "explorer", "name": "탐색기", "match": ["explorer"], "slots": [
        _slot("ask"), _slot("organize"), _slot("similar"), _slot("preview"),
        _slot("reindex"), _slot("related"), _slot("history"), _slot("dashboard")]},
]


# 비어 있지 않으면 load_settings 가 마지막에 덮어쓰는 환경변수
_ENV_OVERRIDES = (
    ("QWEN_BASE_URL", "qwen_base_url"),
    ("QWEN_MODEL", "qwen_model"),
    ("AUTORAG_POST_CUT", "post_cut_mode"),
    ("RETRIEVAL_BACKEND", "retrieval_backend"),
)

# 설정 키 → 그 값을 정하는 환경변수 (기본값이든 덮어쓰기든)
_ENV_KEY = {
    "retrieval_backend": "RETRIEVAL_BACKEND",
    "autorag_cmd": "AUTORAG_CMD",
    "autorag_mcp_cmd": "AUTORAG_MCP_CMD",
    "post_cut_mode": "AUTORAG_POST_CUT",
    "qwen_base_url": "QWEN_BASE_URL",
    "qwen_model": "QWEN_MODEL",
    "mask_model_dir": "MASK_MODEL_DIR",
}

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
        if not merged["ring"].get("layouts"):
            merged["ring"]["layouts"] = copy.deepcopy(RING_LAYOUTS)
        return merged


def ring_defaults():
    r = copy.deepcopy(DEFAULT_SETTINGS["ring"])
    r["layouts"] = copy.deepcopy(RING_LAYOUTS)
    return r


def save_settings(patch):
    """사용자가 바꾼 값만 파일에 남긴다.

    기본값과 환경변수 값은 파일에 쓰지 않는다. 그래야 나중에 환경변수를
    바꾸거나 지웠을 때 그 값이 그대로 반영된다.
    """
    with _lock:
        stored = read_json(SETTINGS_FILE, {})
        if not isinstance(stored, dict):
            stored = {}
        patch = copy.deepcopy(patch or {})
        effective = load_settings()
        for k, v in patch.items():
            # 화면이 설정 전체를 돌려보내도, 환경변수에서 온 값을 그대로
            # 돌려준 것이면 파일에 굳히지 않는다.
            env = _ENV_KEY.get(k)
            if env and os.environ.get(env) and k not in stored and v == effective.get(k):
                continue
            if isinstance(v, dict) and isinstance(DEFAULT_SETTINGS.get(k), dict):
                cur = stored.get(k) if isinstance(stored.get(k), dict) else {}
                cur.update(v)
                stored[k] = cur
            else:
                stored[k] = v
        SETTINGS_FILE.write_text(
            json.dumps(stored, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return load_settings()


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


# 자주 읽는 큰 JSON(문서 목록·이력·가명표)은 파일이 바뀔 때만 다시 읽는다.
# 돌려준 객체는 여럿이 같이 쓰므로, 고친 뒤에는 write_json_cached 로 저장한다.
_json_cache = {}


def _sig(path):
    st = os.stat(path)
    return st.st_mtime_ns, st.st_size


def read_json_cached(path, default):
    try:
        sig = _sig(path)
    except OSError:
        return default
    hit = _json_cache.get(str(path))
    if hit and hit[0] == sig:
        return hit[1]
    data = read_json(path, default)
    _json_cache[str(path)] = (sig, data)
    return data


def write_json_cached(path, data):
    write_json(path, data)
    try:
        _json_cache[str(path)] = (_sig(path), data)
    except OSError:
        _json_cache.pop(str(path), None)
