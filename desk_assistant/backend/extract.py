"""파일 형식별로 텍스트를 뽑는다.

extract(path) -> {title, text, kind, fmt}
"""
import email
import email.policy
import json
import re
import zipfile
from email.utils import parsedate_to_datetime
from pathlib import Path
from xml.etree import ElementTree as ET

TEXT_EXT = {".md", ".txt", ".csv", ".log", ".markdown"}
SUPPORTED = TEXT_EXT | {".json", ".docx", ".pptx", ".xlsx", ".hwpx", ".eml", ".pdf"}
KIND_BY_EXT = {
    ".md": "Markdown",
    ".txt": "텍스트",
    ".csv": "표",
    ".json": "JSON",
    ".docx": "Word",
    ".pptx": "발표",
    ".xlsx": "Excel",
    ".hwpx": "한글",
    ".hwp": "한글",
    ".eml": "메일",
    ".pdf": "PDF",
    ".jpg": "사진",
    ".jpeg": "사진",
    ".png": "사진",
    ".zip": "압축",
    ".exe": "프로그램",
}


class Unsupported(Exception):
    """못 읽는 형식. 메시지는 사람에게 그대로 보인다."""


# ── 텍스트 파일 ─────────────────────────────────────────
def read_text_file(p):
    data = Path(p).read_bytes()
    for enc in ("utf-8-sig", "cp949", "utf-16"):
        try:
            return data.decode(enc)
        except (UnicodeDecodeError, UnicodeError):
            continue
    return data.decode("utf-8", errors="replace")


_SPEAKER_ANY = re.compile(
    r"^(나|사용자|User|AI|ChatGPT|Claude|Assistant)\s*[:：]", re.I | re.M
)
_SPEAKER_TURN = re.compile(
    r"^(나|AI|User|Assistant|ChatGPT|Claude)\s*[:：]", re.I | re.M
)


def _looks_like_chat(text):
    return bool(_SPEAKER_ANY.search(text)) and len(_SPEAKER_TURN.findall(text)) >= 2


# ── JSON 대화 내보내기 ──────────────────────────────────
def _chat_json(data):
    """대화 내보내기면 (제목, 글), 아니면 None."""
    convs = data if isinstance(data, list) else [data]
    title = None
    lines = []
    for conv in convs:
        if not isinstance(conv, dict):
            continue
        if "mapping" in conv:  # ChatGPT
            if title is None and conv.get("title"):
                title = conv.get("title")
            nodes = [n for n in (conv.get("mapping") or {}).values()
                     if isinstance(n, dict) and n.get("message")]
            nodes.sort(key=lambda n: n["message"].get("create_time") or 0)
            for n in nodes:
                m = n["message"]
                role = (m.get("author") or {}).get("role")
                parts = (m.get("content") or {}).get("parts") or []
                txt = "\n".join(x for x in parts if isinstance(x, str)).strip()
                if role in ("user", "assistant") and txt:
                    lines.append(("나" if role == "user" else "AI") + ": " + txt)
        elif "chat_messages" in conv:  # Claude
            if title is None and conv.get("name"):
                title = conv.get("name")
            for m in conv.get("chat_messages") or []:
                if not isinstance(m, dict):
                    continue
                txt = (m.get("text") or "").strip() if isinstance(m.get("text"), str) else ""
                if txt:
                    who = "나" if m.get("sender") == "human" else "AI"
                    lines.append(who + ": " + txt)
        elif isinstance(conv.get("messages"), list):
            if title is None and conv.get("title"):
                title = conv.get("title")
            for m in conv["messages"]:
                if not isinstance(m, dict):
                    continue
                txt = m.get("content")
                if not isinstance(txt, str):
                    txt = m.get("text")
                if not isinstance(txt, str) or not txt.strip():
                    continue
                who = "나" if m.get("role") in ("user", "human") else "AI"
                lines.append(who + ": " + txt.strip())
    if not lines:
        return None
    return (title or "AI 대화"), "\n\n".join(lines)


# ── XML 문서 (docx·pptx·xlsx·hwpx) ──────────────────────
def _local(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _xml_paragraphs(xml_bytes, para_tag="p", text_tag="t"):
    root = ET.fromstring(xml_bytes)
    paras = []
    for el in root.iter():
        if _local(el.tag) != para_tag:
            continue
        s = "".join((t.text or "") for t in el.iter() if _local(t.tag) == text_tag).strip()
        if s:
            paras.append(s)
    return paras


def _docx(p):
    with zipfile.ZipFile(p) as z:
        return "\n\n".join(_xml_paragraphs(z.read("word/document.xml")))


def _pptx(p):
    with zipfile.ZipFile(p) as z:
        names = []
        for n in z.namelist():
            m = re.fullmatch(r"ppt/slides/slide(\d+)\.xml", n)
            if m:
                names.append((int(m.group(1)), n))
        names.sort()
        out = []
        for i, (_, n) in enumerate(names, 1):
            out.append(f"[슬라이드 {i}]")
            out.extend(_xml_paragraphs(z.read(n)))
        return "\n\n".join(out)


def _xlsx(p):
    with zipfile.ZipFile(p) as z:
        if "xl/sharedStrings.xml" not in z.namelist():
            return ""
        return "\n\n".join(_xml_paragraphs(z.read("xl/sharedStrings.xml"), "si", "t"))


def _hwpx(p):
    with zipfile.ZipFile(p) as z:
        names = sorted(n for n in z.namelist()
                       if re.fullmatch(r"Contents/section\d+\.xml", n))
        out = []
        for n in names:
            out.extend(_xml_paragraphs(z.read(n)))
        return "\n\n".join(out)


# ── 메일 ────────────────────────────────────────────────
def _eml(p):
    with open(p, "rb") as f:
        msg = email.message_from_binary_file(f, policy=email.policy.default)
    subject = msg.get("Subject")
    title = str(subject) if subject else Path(p).stem
    body_part = msg.get_body(preferencelist=("plain",))
    is_html = False
    if body_part is None:
        body_part = msg.get_body(preferencelist=("html",))
        is_html = body_part is not None
    body = body_part.get_content() if body_part is not None else ""
    if is_html:
        body = re.sub(r"<[^>]+>", " ", body)
    raw_date = msg.get("Date")
    date = ""
    if raw_date:
        try:
            date = parsedate_to_datetime(str(raw_date)).strftime("%Y-%m-%d")
        except Exception:
            date = str(raw_date)
    text = f"보낸 사람: {msg.get('From') or ''}\n날짜: {date}\n\n{body}"
    return title, text


def _pdf(p):
    try:
        import pypdf
    except ImportError:
        raise Unsupported("PDF를 읽으려면 pypdf가 필요해요 (pip install pypdf)")
    reader = pypdf.PdfReader(str(p))
    return "\n\n".join((page.extract_text() or "") for page in reader.pages)


# ── 진입점 ──────────────────────────────────────────────
def extract(path):
    p = Path(path)
    ext = p.suffix.lower()
    title = p.stem
    kind = "doc"

    if ext in TEXT_EXT:
        text = read_text_file(p)
        if _looks_like_chat(text):
            kind = "chat"
    elif ext == ".json":
        data = json.loads(read_text_file(p))
        chat = _chat_json(data)
        if chat:
            title, text = chat
            kind = "chat"
        else:
            text = json.dumps(data, ensure_ascii=False, indent=1)
    elif ext == ".docx":
        text = _docx(p)
    elif ext == ".pptx":
        text = _pptx(p)
    elif ext == ".xlsx":
        text = _xlsx(p)
    elif ext == ".hwpx":
        text = _hwpx(p)
    elif ext == ".eml":
        title, text = _eml(p)
    elif ext == ".pdf":
        text = _pdf(p)
    elif ext == ".hwp":
        raise Unsupported("HWP(구형)는 아직 못 읽어요. 한글에서 HWPX나 PDF로 저장해 넣어 주세요")
    else:
        raise Unsupported(f"{ext or '확장자 없음'} 형식은 아직 못 읽어요")

    text = text.replace("\r\n", "\n").strip()
    if text.startswith("#"):
        for line in text.split("\n"):
            if line.startswith("# "):
                title = line[2:].strip()
                break
    fmt = KIND_BY_EXT.get(ext) or ext.lstrip(".").upper()
    return {"title": title, "text": text, "kind": kind, "fmt": fmt}
