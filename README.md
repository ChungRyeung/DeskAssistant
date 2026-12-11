# DeskAssistant

> 어떤 앱에서든 글을 골라 **내 PC 문서의 최신 기준**과 대조하는 데스크톱 비서.
> 외부 AI(Qwen)에는 **내 PC에서 먼저 가린 가명 글만** 보냅니다.

![문서 편집기 위에 뜬 액션 링](asset/screenshots/ring.png)

[목적](#목적) · [주요 기능](#주요-기능) · [원리](#원리) · [설치 방법](#설치-방법) · [유관 프로젝트](#유관-프로젝트)

---

## 목적

AI에게 내 문서를 많이 줄수록 답은 좋아집니다. 대신 두 가지 문제가 생깁니다.

- **개인정보가 PC 밖으로 나간다.** 메일·메신저·보고서 초안을 AI에 붙여 넣는 순간 이름·연락처·거래처가 외부 서버로 갑니다.
- **옛 기준으로 쓴 글이 그대로 나간다.** 규정과 결정은 계속 바뀌는데, 옛 메일이나 옛 판 문서를 근거로 쓴 글은 틀린 채로 발송됩니다.

| 기존 방식 | 한계 |
|---|---|
| 클라우드 AI에 직접 붙여 넣기 | 원문 전체가 외부로 전송, 통제 불가 |
| PC 전체 색인 도구 | 편하지만 "내 컴퓨터를 통째로 읽힌다"는 부담 |
| 손으로 지우고 붙여 넣기 | 번거롭고 빠뜨리기 쉬움, 지우면 AI가 문맥을 잃음 |
| 일반 검색 | 옛 판·최신 판을 가리지 않아 옛 기준을 인용 |

DeskAssistant의 원칙은 **찾기는 PC 안에서, 판단은 가명으로, 복원은 내 화면에서만**입니다.

| 하고 싶은 것 | DeskAssistant가 하는 일 |
|---|---|
| 지금 쓰는 글이 최신 기준과 맞는지 바로 확인 | 어느 앱에서든 글을 고르고 `Ctrl + Alt + K` → 액션 링 → 규칙 충돌 검사 |
| 내 문서는 PC 안에서만 검색 | **AutoRAG**가 내 PC에서 색인·검색. 원문은 밖으로 나가지 않음 |
| 외부 AI에는 가명만 | Qwen에 보내기 직전에 **로컬 마스킹 모델**이 이름·연락처 등을 `인물_A`, `전화_1`로 바꿈 |
| 결과는 실명으로 읽기 | 돌아온 판정의 가명을 내 화면에서만 실명으로 되돌림 |

---

## 주요 기능

> 화면은 저장소의 예시 자료(`eval/live`, 가상 인물·회사)로 찍었습니다. 촬영 환경에서는 AutoRAG 대신 로컬 검색을, Qwen 대신 테스트용 응답 서버를 썼습니다.

### 1. 액션 링: 어디서든 글을 고르고 `Ctrl + Alt + K`

<p>
  <img src="asset/screenshots/ring-check.png" width="49%" alt="링에서 실행한 규칙 충돌 검사">
  <img src="asset/screenshots/ring-related.png" width="49%" alt="링에서 실행한 연관 문서 찾기">
</p>

- 워드·파워포인트·메일 등 어느 앱에서든 글을 고르고 단축키를 누르면 커서 옆에 링이 뜹니다. 고른 글 가져오기는 Windows 전용입니다.
- 숫자 `1`~`8`로 바로 실행, `0`은 링 설정, `Esc`는 닫기(폴더 안에서는 뒤로)입니다.
- 링 아래 줄에 고른 글의 길이와 **밖으로 보낼 때 가릴 개인정보 수**를 먼저 보여 줍니다.
- 결과는 그 자리 창으로 뜹니다. 왼쪽은 **규칙 충돌 검사**, 오른쪽은 **연관 문서 찾기**입니다.
- 연관 문서 찾기처럼 내 PC 안에서 끝나는 작업은 원문 그대로 보여 주고, 아무것도 밖으로 보내지 않습니다.
- 기본 버블: 규칙 충돌 검사 · 연관 문서 찾기 · 한 줄 규칙으로 저장 · AI용 요약 복사 · 가명으로 복사 · 보류함 · 변경 이력 · 파일 관리자에 묻기
- 문서 편집기·발표 자료 편집기·탐색기에서는 그 앱에 맞는 배치를 따로 씁니다(출처 각주 넣기, 고친 문장 복사, 발표자 노트에 요약 등).

### 2. 초안 검사: 최신 기준과 대조

![초안 검사 결과](asset/screenshots/check-result.png)

- 초안을 문장 단위로 나누고, 문장마다 내 문서에서 최신 기준을 찾아 Qwen이 판정합니다.
- 판정은 네 가지입니다.
  - **충돌**: 최신 기준과 다름
  - **구버전**: 바뀌기 전 옛 기준을 그대로 따름
  - **정상**
  - **근거 없음**
- 카드마다 바뀐 기준(옛 문장 → 새 문장), 무엇이·언제·왜 바뀌었는지, 근거 문서와 문단 링크를 보여 줍니다.
- 오른쪽 **사고과정**에는 단계마다 어디서(내 PC / 밖) 무엇을 했는지와 걸린 시간을 보여 줍니다.

### 3. 보내기 직전 가리기: AI가 본 글

![AI가 본 글(가명) 보기](asset/screenshots/check-masked.png)

- **내 화면(실명) ↔ AI가 본 글(가명)** 을 바꿔 가며 Qwen에 실제로 보낸 글을 확인할 수 있습니다.
- 검사한 글 아래에 바뀐 쌍을 보여 줍니다(예: `한유진 → 인물_A`, `010-4417-2093 → 전화_2`).
- 가린 뒤에도 실명이 남아 있으면 보내지 않습니다.

### 4. 보류함: 애매한 말은 묻고 기억

![보류함](asset/screenshots/holds.png)

- 사람 이름인지 회사 이름인지 애매하거나 확신이 낮은 말은 일단 `보류_1`처럼 가려서 보내고, 여기서 처리 방법을 묻습니다.
- 회사 이름 / 사람 이름 / 가리지 않기 중에 고르고 **앞으로 같은 방식으로 처리**를 켜 두면 다음부터 알아서 처리합니다. 이 결정은 내 PC의 `masking-rules`에만 저장됩니다.
- 위쪽에는 오늘 Qwen에 보내기 직전에 가린 정보 수를 보여 줍니다.

### 5. 파일 관리자: 내 문서에 묻기 (AutoRAG)

![파일 관리자](asset/screenshots/files.png)

![내 문서에 묻기](asset/screenshots/files-ask.png)

- 폴더를 연결하면 AutoRAG가 색인합니다. 최신판만 검색에 쓰고, 예전 판과 동일본은 이력으로 빼 둡니다.
- 질문하면 AutoRAG가 찾고, 질문과 근거 조각을 가린 뒤 Qwen이 **근거 번호를 붙여** 답합니다. 근거에 없는 내용은 지어내지 않고 "기록에서 찾지 못했어요"라고 답합니다.
- 연결한 폴더는 1분마다 새 파일을 확인합니다. 연결을 끊을 때는 폴더를 **우클릭 → 연결 끊기**를 누릅니다. 앱 목록과 색인에서만 빠지고 원본 파일은 그대로입니다.
- 드라이브 전체(`D:\`), `C:\Windows`, `Program Files`, `AppData`, 사용자 폴더 전체는 연결할 수 없습니다.

### 6. 문서함: 최신판과 이력

![문서함](asset/screenshots/docs.png)

- 같은 문서의 여러 판을 묶어 최신판(`v3`), 이전 판 수, 바뀐 곳 수를 보여 줍니다. 문서마다 들어 있는 개인정보 수도 표시합니다.
- 내 PC 안에서는 원문 그대로 보고, Qwen에 근거로 보낼 때만 가립니다.

### 7. AI 공유: 다른 AI에도 가린 글만

<img src="asset/screenshots/share.png" width="49%" alt="웹 AI용 가명 요약">

- **웹 AI용 가명 요약**: 최신 기준을 가명으로 요약해 복사합니다. ChatGPT 같은 웹 AI에 그대로 붙여 넣으면 됩니다.
- **Claude Code · Cursor 연결(MCP)**: 내장 읽기 전용 MCP 서버(`backend/mcp_server.py`)가 정해진 폴더만 열어 줍니다.
  - 도구: `search_latest` · `read_document` · `list_documents`
  - 응답은 가려서 보냅니다.
  - 원본 파일, 실명·연락처, 이력 폴더, 보류함 항목은 열어 주지 않습니다.

### 8. 액션 링 설정

![액션 링 설정](asset/screenshots/ring-settings.png)

- 버블 8개의 기능·이름·아이콘을 바꿉니다. 오른쪽 목록에서 누르거나 끌어다 놓으면 바로 바뀝니다.
- 버블을 폴더로 만들어 하위 버블을 최대 8개까지 묶을 수 있습니다.
- 앱별 배치(모든 앱 기본, 발표 자료 편집기, 문서 편집기, 탐색기, 앱 추가)와 단축키를 바꿀 수 있습니다.

---

## 원리

![DeskAssistant 동작 흐름](asset/architecture.png)

### 초안 검사 한 번이 지나가는 길

| 단계 | 위치 | 하는 일 | 코드 (`backend/`) |
|---|---|---|---|
| ① 나누기 | 내 PC | 초안을 문장(쟁점) 단위로 나눔 | `judge.py` `check()` |
| ② 찾기 | 내 PC | 문장마다 AutoRAG로 최신 기준 검색. 최신판(`latest/`)만 검색 대상 | `retrieval.py`, `autorag_daemon.mjs` |
| ③ 가리기 | 내 PC | 문장과 근거 조각을 **같은 가명표**로 가림. 정형 정보는 정규식, 이름·회사·주소 등은 마스킹 모델 | `masker.py` `Outbound`, `maskmodel.py` |
| ④ 재검사 | 내 PC | 가린 요청 본문을 다시 검사. 알려진 실명이 남아 있으면 전송 중단 | `masker.py` `outbound_check`, `qwen.py` |
| ⑤ 판정 | 외부 | Qwen이 가명 글과 후보 문장만 보고 JSON으로 답함: 충돌 / 정상 / 관계없음 + 근거 문장 번호 | `qwen.py`, `pipeline.py` |
| ⑥ 확인 | 내 PC | 후보에 없는 문장 번호면 판정을 버리고 검색 결과만 보여 줌. 초안이 그 기준의 옛 판 문장과 같으면 **구버전**으로 표시 | `pipeline.py` `evaluate_check()` |
| ⑦ 복원 | 내 PC | 결과의 가명을 화면에서만 실명으로 되돌림 | `masker.py` `restore()` |

### 무엇이 PC 밖으로 나가나

| 기능 | 밖으로 나가는 것 |
|---|---|
| 초안 검사 · 파일 관리자에 묻기 · 고친 문장 복사 · 발표자 노트에 요약 · 형식 바꾸기 | 가린 글과 가린 근거 조각 → Qwen |
| 가명으로 복사 · AI용 요약 복사 · 웹 AI용 가명 요약 | 가린 글 → 클립보드 |
| MCP (Claude Code · Cursor) | 가린 응답 |
| 연관 문서 찾기 · 변경 이력 · 문서함 · 파일 관리자 목록 | 없음 (내 PC 안에서 원문 그대로) |

### 개인정보 보호 장치

| 장치 | 내용 |
|---|---|
| 보내기 직전 가리기 | Qwen 요청을 만들 때 초안과 근거 조각을 한 가명표로 가림. 같은 사람은 어디서나 같은 가명 |
| 전송 직전 재검사 | 가린 본문에 알려진 실명이 남아 있으면 보내지 않음 → "실명이 섞여 보내지 않았어요" |
| 보류함 | 확신이 낮거나 사람·회사 구분이 애매한 말은 우선 가린 뒤 보류함에서 확인 |
| 가명표 로컬 보관 | 가명 ↔ 실명 대응표는 내 PC 데이터 폴더(`private/`)에만 저장. 밖으로 보내지 않음 |
| 키 보관 | 앱 설정에서 넣은 Qwen 키는 OS 암호화 저장소(Electron `safeStorage`)에 저장 |
| 로컬 서버 잠금 | `127.0.0.1` 전용, 실행마다 새 토큰 필요 |

### 사용 모델

| 역할 | 모델 | 실행 위치 | 비고 |
|---|---|---|---|
| 개인정보 탐지 | 로컬 마스킹 모델 (`skt/A.X-Encoder-base` 파인튜닝, ONNX int8) | 내 PC, CPU | 이름·회사·주소·연락처·계정 등 29종 구간 탐지. [모델 카드](mask_model/MODEL_CARD.md) |
| 판정·답변 | Qwen API `qwen3.8-flash` | 외부 (Alibaba Cloud Model Studio, OpenAI 호환) | 가명 글만 받음. 생각 모드 끔(`enable_thinking: false`) |
| 검색 임베딩 | `Qwen/Qwen3-Embedding-0.6B` | 내 PC (AutoRAG 내장) | AutoRAG 키워드 + 의미 검색 |

- 주민번호·카드·전화·이메일·계좌·키처럼 형식이 정해진 정보는 정규식 규칙을 함께 씁니다.
- 마스킹 모델 파일이나 패키지가 없으면 정형 규칙만으로 가리고, 화면과 `/api/status`에 그 상태를 표시합니다.

### AutoRAG 연동과 대체 경로

- 첫 실행 때 `autorag init`으로 문서 폴더(`latest/`)를 지정하고 `autorag lite refresh`로 색인합니다. 문서나 규칙이 늘면 다시 색인합니다.
- 검색은 라이브러리와 색인을 한 번만 올려 둔 상주 node 프로세스(`autorag_daemon.mjs`, `createAutoRAGLite().retrieve`)가 맡습니다. 검색할 때마다 CLI를 다시 띄우지 않습니다.
- 상주 프로세스가 응답하지 않으면 AutoRAG CLI(`autorag lite retrieve`)로 다시 찾습니다.
- AutoRAG를 쓸 수 없으면 로컬 2-gram 검색으로 계속 동작하고, 화면에 "로컬 검색"으로 표시합니다. 지금 쓰는 엔진은 `GET /api/status`의 `index.backend`(`autorag` / `local`)로 확인할 수 있습니다.

### 한계

- 마스킹이 완전하다고 보장하지 않습니다. 전송 직전 재검사와 보류함으로 보완합니다.
- 날짜·도시명·URL·IP는 가리지 않습니다.
- 형식이나 단서어가 없는 사내 코드(프로젝트 코드명 등)는 놓칠 수 있습니다.
- 판정은 Qwen 응답에 기대므로, 근거가 부족하면 "근거 없음"으로 둡니다.
- 고른 글 자동 가져오기(`Ctrl + Alt + K`)는 Windows 전용입니다.

---

## 설치 방법

### 준비물

- Windows 10/11 (고른 글 가져오기가 Windows 전용)
- Node.js 24 이상 (앱만 띄울 때는 18 이상, AutoRAG는 24 이상)
- Python 3.10 이상 (3.11·3.12 권장)
- Git LFS (마스킹 모델 약 150MB)
- Qwen API 키 (Alibaba Cloud Model Studio)

### 설치·실행

```powershell
git lfs install
git clone https://github.com/ChungRyeung/DeskAssistant.git
cd DeskAssistant
git lfs pull          # mask_model/ 모델 파일
.\start.bat
```

`start.bat`은 처음 한 번 아래 일을 합니다.

1. `.env.example`을 `.env`로 복사
2. `.venv`를 만들고 `requirements.txt`(onnxruntime·tokenizers·numpy·pypdf) 설치
3. `npm install`로 Electron과 AutoRAG(`@autorag/librarian`, Node 24 이상일 때) 설치
4. 앱 실행

Python 패키지가 덜 깔렸으면 앱을 끄고 `install-packages.bat`으로 `.venv`만 다시 설치합니다.

### Qwen API 키

두 곳 중 한 곳에 넣습니다.

- **앱의 설정 화면**: OS 암호화 저장소에 저장되고 `.env`보다 먼저 쓰입니다.
- **저장소 폴더의 `.env`**: `.gitignore`로 막혀 있어 GitHub에 올라가지 않습니다.

```
QWEN_API_KEY=<API 키>
QWEN_BASE_URL=<Model Studio OpenAI 호환 주소>/compatible-mode/v1
QWEN_MODEL=qwen3.8-flash
```

### AutoRAG

- Node 24 이상이면 `start.bat`이 `@autorag/librarian` 2.17.0을 `node_modules`에 설치합니다. 따로 설치할 때는 `npm install`을 실행합니다.
- 첫 실행 때 임베딩 모델 다운로드와 색인으로 몇 분 걸립니다. 그동안 화면에 "AutoRAG 준비 중"이 뜹니다.
- AutoRAG가 없거나 실패해도 로컬 검색으로 계속 동작합니다.

### 예시 자료로 둘러보기

- 앱의 **설정 → 데이터 → 예시 자료 넣기**를 누르면 `eval/live/내 문서/`의 가상 문서(규정·메일·AI 대화 기록 등)를 불러옵니다.
- 문서 폴더 기본값은 `%USERPROFILE%\DeskAssistant\data`이고 `DESK_DATA_DIR`로 바꿀 수 있습니다.

### 서버만 실행 (Electron 없이)

```powershell
.venv\Scripts\python backend\server.py --seed
```

- 출력되는 `http://127.0.0.1:8770/index.html?token=…` 주소를 브라우저로 엽니다.
- `--no-autorag`를 붙이면 AutoRAG 없이 로컬 검색만 씁니다.

### 테스트

```powershell
.venv\Scripts\python -X utf8 -m unittest discover -s backend/tests
```

- 외부로 아무것도 보내지 않습니다.
- Qwen으로 나간 요청 본문에 실명·연락처가 없는지, 문서 보관·검색은 원문을 유지하는지, 가명 요약·MCP 응답이 가려지는지 검사합니다.

### 주요 환경변수

| 이름 | 기본값 | 의미 |
|---|---|---|
| `QWEN_API_KEY` / `QWEN_BASE_URL` / `QWEN_MODEL` | (`.env`) | 판정 모델 연결 |
| `DESK_DATA_DIR` | `%USERPROFILE%\DeskAssistant\data` | 문서 폴더 |
| `DESK_PORT` | `8770` | 로컬 서버 포트 |
| `RETRIEVAL_BACKEND` | `auto` | `local`: AutoRAG 끄고 로컬 검색만 |
| `AUTORAG_CMD` | (자동 탐색) | AutoRAG CLI 경로 |
| `AUTORAG_RESIDENT` | `1` | `0`: 상주 프로세스 없이 매번 CLI 검색 |
| `MASK_MODEL_DIR` | `mask_model/model_onnx` | 마스킹 모델 폴더 |
| `MASK_MODEL_ENABLED` | `1` | `0`: 정형 규칙만으로 가림 (가리기 자체는 유지) |
| `MASK_THREADS` | `4` | 마스킹 모델 CPU 스레드 수 |

### 저장소 구조

```
app/                  Electron 앱
  main.js  preload.js   창·트레이·전역 단축키, 고른 글 가져오기(selection.ps1)
  assets/               앱·트레이 아이콘
  ui/                   화면
    index.html  app.js  boot.js   메인 창 (화면 이동·공통 상태)
    screens/              화면별 코드 (초안 검사·파일 관리자·문서함·보류함·AI 공유·액션 링·설정)
    overlay.html  overlay.js  actions.js   액션 링
    common.js  icons.js  styles.css  fonts/
backend/              로컬 서버 (127.0.0.1)
  server.py             HTTP API
  config.py             경로·설정
  retrieval.py          AutoRAG 검색 · 색인 · 로컬 대체 검색
  autorag_daemon.mjs    AutoRAG 상주 검색 프로세스
  masker.py             마스킹 · 복원 · 보류함 · 전송 전 재검사
  maskmodel.py          마스킹 모델 로드·추론 (onnxruntime)
  qwen.py               Qwen 호출 (보내기 전 재검사 포함)
  judge.py              초안 검사
  answer.py             연관 문서 · 묻기 · 액션 링 작업
  pipeline.py           판정 규칙 · 금지 표식
  corpus.py             문서 쪼개기 · 2-gram
  extract.py            파일에서 글 뽑기 (md·txt·docx·pdf·eml·json 등)
  vault.py              문서 보관(최신판·이력), 폴더 감시
  sources.py            연결 폴더 · 색인 상태 · 폴더 동기화
  files.py              파일 관리자 목록·미리보기
  share.py              AI 공유용 가명 요약
  seed.py               예시 자료 넣기
  mcp_server.py         읽기 전용 MCP 서버
  tests/                테스트
scripts/              Electron 설치 보조
mask_model/           마스킹 모델 (ONNX int8, Git LFS) · 모델 카드
eval/                 시연·평가용 가상 문서
asset/                README 그림 (architecture.png, screenshots/)
start.bat  install-packages.bat  requirements.txt  package.json  .env.example
LICENSE  NOTICE        Apache-2.0 라이선스 · 제3자 구성 요소 표기
```

---

## 유관 프로젝트

| 프로젝트 | 이 저장소와의 관계 |
|---|---|
| [AutoRAG](https://github.com/Marker-Inc-Korea/AutoRAG) · [`@autorag/librarian`](https://www.npmjs.com/package/@autorag/librarian) | 내 PC 문서 색인·검색 엔진. npm 패키지 `@autorag/librarian` 2.17.0을 기본 검색 경로로 씀 |
| [KoMask (korean-pii-redactor-komask)](https://github.com/ChungRyeung/korean-pii-redactor-komask) | 한국어 개인정보 탐지·비식별화 엔진. 텍스트·PDF·이미지를 오프라인 CPU로 처리 |
| [마스킹 모델 카드](mask_model/MODEL_CARD.md) | 이 저장소에 든 마스킹 모델(`skt/A.X-Encoder-base` 파인튜닝)의 학습 데이터·점수·한계 |

## 라이선스와 출처

- 이 저장소: [Apache License 2.0](LICENSE), Copyright 2026 ChungRyeung. 함께 실린 제3자 구성 요소는 [NOTICE](NOTICE)에 정리했습니다.
- 마스킹 모델(`mask_model/`): `skt/A.X-Encoder-base`(Apache-2.0, 사본 `mask_model/LICENSE-Apache-2.0.txt`)를 파인튜닝한 가중치로, 바탕 모델과 학습 데이터의 조건을 따릅니다. 상세 표기는 [모델 카드](mask_model/MODEL_CARD.md) 7장
- 학습 데이터: KDPII (CC BY 4.0), KLUE-NER (CC BY-SA 4.0)
- 글꼴: Pretendard (SIL OFL 1.1), `app/ui/fonts/Pretendard-LICENSE.txt`
- 저장소의 인물·회사·연락처는 모두 가상 값입니다.
