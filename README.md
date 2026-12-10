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
| ② 가리기 | 내 PC | **로컬 마스킹 모델**이 문장 + 근거 조각을 가명(`인물_A`, `전화_1` …)으로 치환 |
| ③ 판정 | 외부 | **Qwen API**가 가명만 보고 판정: 최신 기준과 충돌 / 옛 기준 인용 / 정상 |
| ④ 복원 | 내 PC | 결과를 실명으로 되돌려 화면에만 표시 |

- 외부로 나가는 것: 가명 처리된 문장과 근거 조각뿐
- 가명 ↔ 실명 대응표: 프로세스 메모리에만 보관. 파일·로그 기록 없음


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
- 마스킹 모델 로드 실패 시: 규칙만으로 마스킹, 화면과 `/api/status`에 "로컬 규칙" 표시
- 학습 데이터·점수·한계: [mask_model/MODEL_CARD.md](mask_model/MODEL_CARD.md)

---

## 4. AutoRAG Agent 연동

AutoRAG(`@autorag/librarian`) = **기본 검색 경로**

| 기능 | 동작 | 코드 |
|---|---|---|
| 색인 생성 | 첫 실행 시 `autorag init`으로 문서 폴더(`latest/`) 지정 → `autorag lite refresh`로 색인 | `backend/retrieval.py` `init_autorag()`, `refresh()` |
| 색인 갱신 | 문서·규칙 추가 1초 후 자동 재색인 | `backend/retrieval.py` `on_vault_change()` |
| 상주 검색 | 라이브러리·색인을 한 번만 적재한 node 프로세스로 검색(`createAutoRAGLite().retrieve`). 검색마다 CLI 재실행 없음 | `backend/autorag_daemon.mjs`, `backend/retrieval.py` `_Resident` |
| **초안 검사** | 초안을 문장 단위로 분할 → 문장별 AutoRAG 최신 기준 검색 → Qwen 판정 | `backend/judge.py` `check()` → `judge_search()` |
| **관련 문서 찾기** | 선택한 글과 관련된 내 문서 제시 | `backend/judge.py` `related()` |
| **파일 관리자에 묻기** | 질문 → AutoRAG 검색 → 조각 마스킹 → Qwen이 근거 번호 붙여 답변 | `backend/judge.py` `ask()` |

**대체 경로**
- 상주 프로세스 무응답 → AutoRAG CLI(`autorag lite retrieve`)로 재검색
- AutoRAG 사용 불가 → 로컬 2-gram 검색. 화면에 "로컬 검색 (AutoRAG 꺼짐)" 표시
- 현재 검색 엔진 확인: `GET /api/status` → `index.backend` (`autorag` / `local`)

---

## 5. 개인정보 보호 장치

| 장치 | 내용 |
|---|---|
| 전송 직전 재검사 | Qwen 전송 본문 최종 검사. 알려진 실명이 남아 있으면 전송 중단 → "실명이 섞여 보내지 않았어요" |
| 보류함 | 확신이 낮거나 사람·회사 구분이 애매한 구간은 우선 마스킹 후 보류함에 표시. 사용자가 해제 가능 |
| 대응표 메모리 보관 | 가명 ↔ 실명 대응표 파일·로그 기록 없음 |
| 로컬 서버 잠금 | `127.0.0.1` 전용, 실행마다 새 토큰 필요 |
| MCP 내보내기도 가명 | 내장 읽기 전용 MCP 서버(`backend/mcp_server.py`)도 마스킹된 내용만 제공 |

---

## 6. 실행 방법

### 준비물

- Windows 10/11 (선택한 글 읽기 기능이 Windows 전용)
- Node.js 24 이상
- Python 3.10 이상 (3.12에서 확인)
- Git LFS (마스킹 모델 약 150MB)
- Qwen API 키 (Alibaba Cloud Model Studio)

### 설치

```powershell
git lfs install
git clone https://github.com/ChungRyeung/DeskAssistant.git
cd DeskAssistant
git lfs pull                      # mask_model/ 모델 파일

npm install                       # Electron
npm install -g @autorag/librarian # AutoRAG Agent

python -m venv .venv              # 앱이 .venv 파이썬을 자동 탐색
.venv\Scripts\pip install -r requirements-masking.txt
```

### Qwen API 설정

```powershell
$env:QWEN_API_KEY  = "<API 키>"
$env:QWEN_BASE_URL = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"   # Model Studio OpenAI 호환 주소
$env:QWEN_MODEL    = "qwen3.8-flash"
```

- 앱 설정 화면에서도 입력 가능 → OS 암호화 저장소(Electron `safeStorage`)에 저장, 평문 파일 기록 없음

### 실행

```powershell
npm run seed     # 첫 실행: 가상 인물·회사 예시 문서 포함
npm start        # 이후
```

- `backend/server.py`(`127.0.0.1` 전용 로컬 서버) 함께 실행
- 첫 실행 시 AutoRAG 임베딩 모델 다운로드·색인으로 수 분 소요 → 화면에 "AutoRAG 준비 중"
- 문서 폴더 기본값: `%USERPROFILE%\DeskAssistant` (변경: `DESK_DATA_DIR`)

### 시연용 문서

- `eval/live/내 문서/`: 시연용 가상 문서(규정·메일·AI 대화 기록 등)
- `eval/live/data/`: 위 문서를 미리 넣어 둔 문서 폴더. 저장소 보호를 위해 복사해서 사용

```powershell
Copy-Item -Recurse eval\live\data $env:TEMP\desk-demo
$env:DESK_DATA_DIR = "$env:TEMP\desk-demo"
npm start
```

### 서버만 실행 (Electron 없이)

```powershell
.venv\Scripts\python backend\server.py --seed
```

- 출력되는 `http://127.0.0.1:8770/index.html?token=…` 주소를 브라우저로 열기
- `--no-autorag`: AutoRAG 없이 로컬 검색만

### 테스트

```powershell
.venv\Scripts\python -X utf8 -m unittest discover -s backend/tests -p "test_*.py"
```

- 테스트 36개, 외부 API는 mock
- 검증 항목: **외부 전송 본문에 실명 미포함**, **마스킹 모델 실제 동작 여부**

### 주요 환경변수

| 이름 | 기본값 | 의미 |
|---|---|---|
| `QWEN_API_KEY` / `QWEN_BASE_URL` / `QWEN_MODEL` | (없음) | 판정 모델 연결 |
| `DESK_DATA_DIR` | `%USERPROFILE%\DeskAssistant` | 문서 폴더 |
| `RETRIEVAL_BACKEND` | `auto` | `local`: AutoRAG 끄고 로컬 검색만 |
| `AUTORAG_RESIDENT` | `1` | `0`: 상주 프로세스 없이 매번 CLI 검색 |
| `MASK_MODEL_ENABLED` | `1` | `0`: 규칙만으로 마스킹 (마스킹 자체는 유지) |
| `MASK_THREADS` | `4` | 마스킹 모델 CPU 스레드 수 |

- 마스킹 설정 전체: [backend/masking/README.md](backend/masking/README.md)

---

## 7. 저장소 구조

```
app/              Electron 앱 (창·트레이·전역 단축키, 화면은 app/ui/)
backend/          로컬 서버
  server.py         HTTP API (127.0.0.1)
  retrieval.py      AutoRAG 검색 · 색인 · 로컬 대체 검색
  autorag_daemon.mjs  AutoRAG 상주 검색 프로세스
  masker.py         마스킹 · 복원 · 보류함 · 전송 전 재검사
  masking/          마스킹 모델 로드·추론 (onnxruntime)
  judge.py          초안 검사 · 관련 문서 · 묻기, Qwen 호출
  pipeline.py       판정 규칙
  vault.py          문서 보관(최신판·이력), 폴더 감시
  mcp_server.py     읽기 전용 MCP 서버
  tests/            테스트
mask_model/       마스킹 모델 (ONNX int8, Git LFS) · 모델 카드
eval/             시연·평가용 가상 문서
```

---

## 8. 한계

- 마스킹 완전성 미보장 → 전송 전 재검사·보류함으로 보완
- 날짜·도시명·URL·IP는 마스킹 대상 아님
- 형식·단서어 없는 사내 코드(프로젝트 코드명 등)는 누락 가능
- 판정은 Qwen 응답 의존 → 근거 부족 시 "근거 없음"

## 9. 라이선스와 출처

- 마스킹 모델 기반: `skt/A.X-Encoder-base` (Apache-2.0), 사본 `mask_model/LICENSE-Apache-2.0.txt`
- 학습 데이터: KDPII (CC BY 4.0), KLUE-NER (CC BY-SA 4.0). 상세 표기는 모델 카드 7장
- 저장소의 인물·회사·연락처는 모두 가상 값