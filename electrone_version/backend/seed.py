"""예시 자료: 규정 4건과 프로젝트A 11건을 폴더에 쓰고 볼트에 넣는다.

인물·회사·연락처는 모두 가상 값이다.
python backend/seed.py [폴더] 로도 돌릴 수 있다.
"""
import base64
import json
import os
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

import config
import vault

# (파일 이름, 파일 날짜, 본문)
POLICY = [('재택근무_규정.md',
  '2026-01-01',
  '# 재택근무\n'
  '\n'
  '문서 ID: DOC-POL-001\n'
  '버전: v2\n'
  '근거 ID: EV-LAT-001#C01\n'
  '\n'
  '재택근무는 주 2회 이내이며 전일 18:00까지 사내 포털에서 신청한다.\n'),
 ('야간배포 규정 v1 (구버전).md',
  '2026-06-01',
  '# 야간 배포\n'
  '\n'
  '문서 ID: DOC-POL-002\n'
  '버전: v1\n'
  '시행일: 2026-06-01\n'
  '근거 ID: EV-OLD-002#C01\n'
  '\n'
  '야간 배포는 팀장 구두 승인만으로 진행할 수 있다.\n'),
 ('야간배포_규정_최종.md',
  '2026-11-01',
  '# 야간 배포\n'
  '\n'
  '문서 ID: DOC-POL-002\n'
  '버전: v2\n'
  '시행일: 2026-11-01\n'
  '근거 ID: EV-LAT-002#C01\n'
  '\n'
  '야간 배포는 배포 2시간 전까지 전자 승인 티켓 결재를 완료해야 한다.\n'
  '\n'
  '변경 이유: 구두 승인은 기록이 남지 않아 장애 원인을 추적하기 어려웠음\n'),
 ('외주계정 규정.md',
  '2026-01-01',
  '# 외주 계정\n'
  '\n'
  '문서 ID: DOC-POL-003\n'
  '버전: v2\n'
  '근거 ID: EV-LAT-003#C01\n'
  '\n'
  '외주 인력에게 운영 DB 마스터 계정을 부여할 수 없다.\n')]

# (파일 이름, 파일 날짜, 형식, 내용)  형식: txt · docx(문단 목록) · eml([제목, Date, 본문]) · chat(대화 하나)
PROJECT_A = [('제출규칙.txt',
  '2026-11-20',
  'txt',
  '# 보고서 제출 규칙\n\n작성일: 2026-11-20\n\n- 마감: 매주 금요일 17시\n- 형식: PDF 파일로 첨부해 제출\n- 받는 사람: 김민지 매니저\n'),
 ('제출규칙_최종.docx',
  '2026-11-24',
  'docx',
  ['보고서 제출 규칙',
   '작성일: 2026-11-24',
   '- 마감: 매주 금요일 18시',
   '- 형식: PDF 파일로 첨부해 제출',
   '- 받는 사람: 김민지 매니저',
   '변경 이유: 검수팀 퇴근 시간에 맞춤']),
 ('제출규칙_최종 - 복사본.docx',
  '2026-11-24',
  'docx',
  ['보고서 제출 규칙',
   '작성일: 2026-11-24',
   '- 마감: 매주 금요일 18시',
   '- 형식: PDF 파일로 첨부해 제출',
   '- 받는 사람: 김민지 매니저',
   '변경 이유: 검수팀 퇴근 시간에 맞춤']),
 ('제출규칙_최종_진짜최종(2).docx',
  '2026-11-28',
  'docx',
  ['보고서 제출 규칙',
   '작성일: 2026-11-28',
   '- 마감: 매주 금요일 18시',
   '- 형식: 공유 드라이브 링크로 제출 (PDF 첨부 금지)',
   '- 받는 사람: 김민지 매니저',
   '변경 이유: 파일 버전이 섞이는 문제를 막으려고']),
 ('회의록 관리 방법.txt',
  '2026-11-20',
  'txt',
  '# 회의록 관리 방법\n\n작성일: 2026-11-20\n\n회의록은 팀 노션 페이지에 함께 올린다.\n'),
 ('회의록 관리 방법 수정.txt',
  '2026-11-28',
  'txt',
  '# 회의록 관리 방법\n'
  '\n'
  '작성일: 2026-11-28\n'
  '\n'
  '회의록은 로컬 meeting-notes 폴더에 저장하고 외부 서비스에는 올리지 않는다.\n'
  '\n'
  '변경 이유: 외부 서비스에 회의록을 올리지 않기로 함\n'),
 ('12월3일 회의 정리(최종).md',
  '2026-12-03',
  'txt',
  '# 12월 3일 주간 회의\n'
  '\n'
  '회의일: 2026-12-03\n'
  '참석: 김민지, 이도윤, 최서연\n'
  '\n'
  '검수가 금요일 오전으로 당겨져서, 보고서 마감은 목요일 18시로 앞당긴다.\n'
  '\n'
  '중간보고 발표 자료는 박준호 님께 검수 전날까지 공유한다.\n'),
 ('팀 역할.md',
  '2026-11-15',
  'txt',
  '# 팀 역할\n\n작성일: 2026-11-15\n\n보고서 제출 담당자는 김민지 매니저다.\n\n발표 자료 정리는 이도윤 님이 맡는다.\n'),
 ('검수 일정 메일 (11-22).eml',
  '2026-11-22',
  'eml',
  ['[한빛] 프로젝트A 검수 일정 안내',
   'Sat, 22 Nov 2026 10:00:00 +0900',
   '프로젝트A 검수는 12월 5일 금요일 오후에 시작하고, 기간은 5영업일입니다.\n\n문의: 박준호 010-2345-6789']),
 ('고객사 검수 일정 (2).eml',
  '2026-12-01',
  'eml',
  ['[한빛] 프로젝트A 검수 일정 안내',
   'Mon, 01 Dec 2026 09:30:00 +0900',
   '검수는 금요일 오전 9시에 시작하고, 기간은 3영업일입니다.\n\n문의: 박준호 010-2345-6789']),
 ('대화 내보내기 (3).json',
  '2026-11-30',
  'chat',
  {'title': '일정 정리',
   'mapping': {'a': {'message': {'author': {'role': 'user'},
                                 'create_time': 1,
                                 'content': {'parts': ['검수 전에 자료 취합 시간을 얼마나 잡아야 할까?']}}},
               'b': {'message': {'author': {'role': 'assistant'},
                                 'create_time': 2,
                                 'content': {'parts': ['자료 취합과 내부 검토에 반나절 정도 잡아 두면 안전해요.']}}}}})]

MAIL_FROM_NAME = "한빛 검수팀"
MAIL_FROM_ADDR = "review@example.com"


def seed_dir():
    return config.DATA_DIR / "예시 자료"


def _touch(p, date):
    t = time.mktime(time.strptime(date, "%Y-%m-%d")) + 9 * 3600
    os.utime(p, (t, t))


def _docx(path, paras):
    body = "".join(f"<w:p><w:r><w:t xml:space=\"preserve\">{escape(t)}</w:t></w:r></w:p>" for t in paras)
    doc = ("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
           "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">"
           f"<w:body>{body}</w:body></w:document>")
    ct = ("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"
          "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
          "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>"
          "<Default Extension=\"xml\" ContentType=\"application/xml\"/>"
          "<Override PartName=\"/word/document.xml\" "
          "ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>"
          "</Types>")
    rels = ("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
            "<Relationship Id=\"rId1\" "
            "Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" "
            "Target=\"word/document.xml\"/></Relationships>")
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", ct)
        z.writestr("_rels/.rels", rels)
        z.writestr("word/document.xml", doc)


def _eml(subject, date, body):
    name = base64.b64encode(MAIL_FROM_NAME.encode("utf-8")).decode("ascii")
    return (f"From: =?utf-8?b?{name}?= <{MAIL_FROM_ADDR}>\n"
            f"Subject: {subject}\n"
            f"Date: {date}\n"
            "Content-Type: text/plain; charset=utf-8\n"
            f"\n{body}\n")


def _write(path, kind, content):
    if kind == "docx":
        _docx(path, content)
    elif kind == "eml":
        path.write_text(_eml(*content), encoding="utf-8")
    elif kind == "chat":
        path.write_text(json.dumps([content], ensure_ascii=False, indent=1), encoding="utf-8")
    else:
        path.write_text(content, encoding="utf-8")


def load(target_dir=None):
    root = Path(target_dir) if target_dir else Path(tempfile.mkdtemp(prefix="desk_seed_"))
    out = []
    pol = root / "규정"
    pol.mkdir(parents=True, exist_ok=True)
    for name, date, text in POLICY:
        p = pol / name
        p.write_text(text, encoding="utf-8")
        _touch(p, date)
        out.append(vault.ingest_file(p))
    pa = root / "프로젝트A"
    pa.mkdir(parents=True, exist_ok=True)
    for name, date, kind, content in PROJECT_A:
        p = pa / name
        _write(p, kind, content)
        _touch(p, date)
        out.append(vault.ingest_file(p))
    return out


def example_source():
    """저장소에 있는 실연 문서 폴더(eval/live/내 문서 → eval/demo/내 문서). 없으면 None."""
    for d in config.EXAMPLE_DIRS:
        if Path(d).is_dir():
            return Path(d)
    return None


def load_examples(target_dir=None):
    """예시 자료 넣기: 실연 문서를 '예시 자료' 폴더로 복사하고(날짜 유지), 오래된 것부터 넣는다.

    저장소의 평가 문서가 없으면 내장 예시(규정·프로젝트A)를 쓴다. 넣은 폴더는 파일 관리자의
    연결 폴더에 더한다. 원본 eval 폴더는 고치지 않는다.
    """
    import shutil
    src = example_source()
    root = Path(target_dir) if target_dir else seed_dir()
    if src is None:
        out = load(root)
    else:
        mt = config.read_json(src.parent / "mtimes.json", {})
        files_ = []
        for p in src.rglob("*"):
            if not p.is_file() or p.name.startswith((".", "~$")):
                continue
            rel = p.relative_to(src).as_posix()
            dst = root / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, dst)
            t = mt.get(rel)
            if t:
                os.utime(dst, (t, t))
            files_.append((t or dst.stat().st_mtime, dst))
        files_.sort(key=lambda x: (x[0], str(x[1])))
        out = [vault.ingest_file(p, quiet=False) for _, p in files_]
    s = config.load_settings()
    srcs = list(s.get("sources") or [])
    if str(root) not in srcs:
        config.save_settings({"sources": srcs + [str(root)]})
    return {"folder": str(root), "source": str(src) if src else "내장 예시",
            "count": len(out), "ok": sum(1 for r in out if r.get("status") == "ok"),
            "duplicate": sum(1 for r in out if r.get("status") == "duplicate"),
            "unsupported": sum(1 for r in out if r.get("status") == "unsupported")}


if __name__ == "__main__":
    target = sys.argv[1] if len(sys.argv) > 1 else seed_dir()
    for r in load(target):
        print(r.get("status"), r.get("doc_id"), r.get("version"), r.get("file") or "")
