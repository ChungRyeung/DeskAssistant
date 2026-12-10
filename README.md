# DeskAssistant: 로컬 마스킹 기반 최신 기준 대조 데스크톱 비서

> AI에게 보내는 글의 개인정보는 **내 PC에서 먼저 가리고**, 최신 기준은 **AutoRAG**로 내 문서에서 찾는 데스크톱 비서.

---

## 1. 문제 정의

**AI에 내 문서를 줄수록 답은 좋아지지만, 개인정보는 PC 밖으로 나간다.**

- 메일·메신저·보고서 초안을 AI에 붙여 넣는 순간 → 이름·연락처·거래처·계좌가 외부 서버로 전송
- 사내 규정은 수시로 개정 → 옛 메일·옛 판 문서를 근거로 쓴 글은 틀린 내용 그대로 발송

### 기존 방식의 한계

| 방식 | 한계 |
|---|---|
| 클라우드 AI에 직접 붙여 넣기 | 원문 전체 외부 전송, 통제 불가 |
| PC 전체 색인 도구 | 편리하지만 "내 컴퓨터를 통째로 읽힌다"는 부담 |
| 수동 지우기 | 번거롭고 누락 발생, 지우면 AI가 문맥을 잃음 |
| 일반 검색 | 옛 판·최신 판 구분 없이 검색 → 옛 기준 인용 |

---

## 2. DeskAssistant의 답

**찾기는 PC 안에서, 판단은 가명으로, 복원은 내 화면에서만.**

| 단계 | 위치 | 핵심 |
|---|---|---|
| ① 찾기 | 내 PC | **AutoRAG**가 내 문서를 원문 그대로 색인·검색. 외부 전송 없음 |
| ② 가리기 | 내 PC | **로컬 마스킹 모델**이 Qwen에 보내기 직전에 문장 + 근거 조각을 가명(`인물_A`, `전화_1` …)으로 치환 |
| ③ 판정 | 외부 | **Qwen API**가 가명만 보고 판정: 최신 기준과 충돌 / 옛 기준 인용 / 정상 |
| ④ 복원 | 내 PC | 결과를 실명으로 되돌려 화면에만 표시 |

- 외부로 나가는 것: 가명 처리된 문장과 근거 조각뿐
- 밖으로 나가는 모든 길(Qwen 판정·묻기, 가명으로 복사, 웹 AI용 가명 요약, MCP 응답)은 가린 뒤에 나감
- 내 PC 안에서만 쓰는 기능(관련 문서 찾기, 바뀐 이력, 문서함, 파일 관리자)은 원문 그대로

### 동작 흐름

![DeskAssistant 동작 흐름](asset/architecture.png)

---

## 3. 사용 모델

| 역할 | 모델 | 실행 위치 | 비고 |
|---|---|---|---|
| **개인정보 탐지** | 로컬 마스킹 모델 (`skt/A.X-Encoder-base` 파인튜닝, ONNX int8) | 내 PC, CPU | 이름·회사·주소·연락처·계정 등 **29종** 개인정보 구간 탐지. 사전 학습 모델, `mask_model/` |
| **판정·답변** | Qwen API `qwen3.8-flash` | 외부 (Alibaba Cloud Model Studio, OpenAI 호환) | 가명 처리된 글만 수신. 생각 모드 끔(`enable_thinking: false`) |
| **검색 임베딩** | `Qwen/Qwen3-Embedding-0.6B` | 내 PC (AutoRAG 내장) | AutoRAG 키워드 + 의미 검색 |

- 형식이 정해진 정보(주민번호·카드·전화·이메일·계좌·키): 정규식 규칙 병행
- 마스킹 모델 파일이나 패키지가 없으면: 정형 규칙만으로 마스킹, 화면과 `/api/status`에 표시
- 학습 데이터·점수·한계: [mask_model/MODEL_CARD.md](mask_model/MODEL_CARD.md)

---

## 4. AutoRAG Agent 연동

AutoRAG(`@autorag/librarian`) = **기본 검색 경로**. 아래 코드는 모두 `backend/` 기준.

| 기능 | 동작 | 코드 |
|---|---|---|
| 색인 생성 | 첫 실행 시 `autorag init`으로 문서 폴더(`latest/`) 지정 → `autorag lite refresh`로 색인 | `retrieval.py` `init_autorag()`, `refresh()` |
| 색인 갱신 | 문서·규칙 추가 후 자동 재색인 | `retrieval.py` `on_vault_change()` |
| 상주 검색 | 라이브러리·색인을 한 번만 적재한 node 프로세스로 검색(`createAutoRAGLite().retrieve`). 검색마다 CLI 재실행 없음 | `autorag_daemon.mjs`, `retrieval.py` `_Resident` |
| **초안 검사** | 초안을 문장 단위로 분할 → 문장별 AutoRAG 최신 기준 검색 → Qwen 판정 | `judge.py` `check()` → `judge_search()` |
| **관련 문서 찾기** | 선택한 글과 관련된 내 문서 제시 | `answer.py` `related()` |
| **파일 관리자에 묻기** | 질문 → AutoRAG 검색 → 조각 마스킹 → Qwen이 근거 번호 붙여 답변 | `answer.py` `ask()` |

**대체 경로**
- 상주 프로세스 무응답 → AutoRAG CLI(`autorag lite retrieve`)로 재검색
- AutoRAG 사용 불가 → 로컬 2-gram 검색. 화면에 "로컬 검색 (AutoRAG 꺼짐)" 표시
- 현재 검색 엔진 확인: `GET /api/status` → `index.backend` (`autorag` / `local`)

---

## 5. 개인정보 보호 장치

| 장치 | 내용 |
|---|---|
| 보내기 직전 가리기 | Qwen 요청을 만들 때 `masker.Outbound`가 초안과 근거 조각을 가명으로 바꿈 |
| 전송 직전 재검사 | 가린 요청 본문을 `outbound_check`로 다시 검사. 알려진 실명이 남아 있으면 전송 중단 → "실명이 섞여 보내지 않았어요" |
| 보류함 | 확신이 낮거나 사람·회사 구분이 애매한 구간은 우선 마스킹 후 보류함에 표시. 사용자가 해제 가능 |
| 가명표 로컬 보관 | 가명 ↔ 실명 대응표는 내 PC 데이터 폴더(`private/`)에만 저장. 밖으로 보내지 않음 |
| 키 보관 | 앱 설정에서 넣은 Qwen 키는 OS 암호화 저장소(Electron `safeStorage`)에 저장 |
| 로컬 서버 잠금 | `127.0.0.1` 전용, 실행마다 새 토큰 필요 |
| MCP 내보내기도 가명 | 내장 읽기 전용 MCP 서버(`backend/mcp_server.py`)도 마스킹된 내용만 제공 |

---

## 6. 실행 방법

### 준비물

- Windows 10/11 (선택한 글 가져오기 기능이 Windows 전용)
- Node.js 24 이상 (앱만 띄울 때는 18 이상, AutoRAG는 24 이상)
- Python 3.10 이상 (3.11·3.12 권장)
- Git LFS (마스킹 모델 약 150MB)
- Qwen API 키 (Alibaba Cloud Model Studio)

### 설치·실행

```powershell
git lfs install
git clone https://github.com/ChungRyeung/DeskAssistant.git
cd DeskAssistant
git lfs pull                      # mask_model/ 모델 파일
.\start.bat
```

`start.bat`이 처음 한 번 아래를 자동으로 합니다.
- `.env.example`을 `.env`로 복사
- `.venv`를 만들고 `requirements.txt`(onnxruntime·tokenizers·numpy·pypdf) 설치
- `npm install`로 Electron과 AutoRAG(`@autorag/librarian`, Node 24 이상일 때) 설치 후 앱 실행
- 패키지가 덜 깔렸으면 앱을 끄고 `install-packages.bat`으로 `.venv`만 다시 설치

### Qwen API 설정

저장소 폴더의 `.env`에 넣습니다(`.env`는 `.gitignore`로 막혀 올라가지 않음).

```
QWEN_API_KEY=<API 키>
QWEN_BASE_URL=<Model Studio OpenAI 호환 주소>/compatible-mode/v1
QWEN_MODEL=qwen3.8-flash
```

- 앱 설정 화면에서도 입력 가능 → OS 암호화 저장소에 저장되고 `.env`보다 먼저 사용

### AutoRAG 설치

- `start.bat`이 Node 24 이상이면 `@autorag/librarian`(2.17.0)을 `node_modules`에 설치. 따로 설치할 때는 `npm install`
- 첫 실행 시 AutoRAG 임베딩 모델 다운로드·색인으로 수 분 소요 → 화면에 "AutoRAG 준비 중"
- AutoRAG가 없거나 실패하면 로컬 2-gram 검색으로 계속 동작

### 시연용 문서

- `eval/live/내 문서/`: 시연용 가상 문서(규정·메일·AI 대화 기록 등)
- 앱에서 **설정 → 데이터 → 예시 자료 넣기**로 불러옴
- 문서 폴더 기본값: `%USERPROFILE%\DeskAssistant\data` (변경: `DESK_DATA_DIR`)

### 연결 폴더

- 파일 관리자에서 폴더를 연결하면 1분마다 새 파일을 넣음
- 드라이브 전체(`D:\`)·`C:\Windows`·`Program Files`·`AppData`·사용자 폴더 전체는 연결 불가
- 연결 끊기: 왼쪽 폴더 목록에서 **우클릭 → 연결 끊기** (앱 목록·AutoRAG 색인에서만 빠지고 원본 파일은 그대로)

### 서버만 실행 (Electron 없이)

```powershell
.venv\Scripts\python backend\server.py --seed
```

- 출력되는 `http://127.0.0.1:8770/index.html?token=…` 주소를 브라우저로 열기
- `--no-autorag`: AutoRAG 없이 로컬 검색만

### 테스트

```powershell
.venv\Scripts\python -X utf8 -m unittest discover -s backend/tests
```

- 외부 전송 없음
- 검증 항목: **Qwen으로 나간 요청 본문에 실명·연락처 미포함**, 문서 보관·검색은 원문 유지, 가명 요약·MCP 응답 마스킹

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
| `MASK_MODEL_ENABLED` | `1` | `0`: 규칙만으로 마스킹 (마스킹 자체는 유지) |
| `MASK_THREADS` | `4` | 마스킹 모델 CPU 스레드 수 |

---

## 7. 저장소 구조

```
app/                  Electron 앱
  main.js  preload.js   창·트레이·전역 단축키, 선택한 글 가져오기(selection.ps1)
  ui/                   화면
    index.html  app.js    메인 창 (화면 이동·공통 상태)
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
  answer.py             관련 문서 · 묻기 · 액션 링 작업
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
asset/                README 그림
start.bat  install-packages.bat  requirements.txt  package.json  .env.example
```

---

## 8. 한계

- 마스킹 완전성 미보장 → 전송 전 재검사·보류함으로 보완
- 날짜·도시명·URL·IP는 마스킹 대상 아님
- 형식·단서어 없는 사내 코드(프로젝트 코드명 등)는 누락 가능
- 판정은 Qwen 응답 의존 → 근거 부족 시 "근거 없음"
- 선택한 글 자동 가져오기(Ctrl+Alt+K)는 Windows 전용

## 9. 라이선스와 출처

- 마스킹 모델 기반: `skt/A.X-Encoder-base` (Apache-2.0), 사본 `mask_model/LICENSE-Apache-2.0.txt`
- 학습 데이터: KDPII (CC BY 4.0), KLUE-NER (CC BY-SA 4.0). 상세 표기는 모델 카드 7장
- 저장소의 인물·회사·연락처는 모두 가상 값
