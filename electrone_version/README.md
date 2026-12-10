# DeskAssistant · Electron 판 (electrone_version)

내 PC 문서에서 최신 기준을 찾아 초안과 대조하고, Qwen에 보내기 **직전에만** 개인정보를 가리는 데스크톱 비서입니다. 화면은 Figma `[v5] Screens` 11개를 기준으로 만들었습니다.

## 흐름: 앱 > 검열 > Qwen

| 단계 | 어디서 | 글 |
|---|---|---|
| 파일 넣기·판 묶기·AutoRAG 색인·검색·화면 | 내 PC | **원문** |
| 보내기 직전에 가리기 (`masker.Outbound`) | 내 PC | 원문 → 가명 |
| 보내기 전 검사 (`outbound_check`) | 내 PC | 가명 글 전체를 다시 확인, 걸리면 보내지 않음 |
| Qwen 판정·답 (`qwen3.8-flash`) | 밖 | 가명 |
| 실명 되돌리기 | 내 PC | 가명 → 원문 (화면에서만) |

밖으로 나가는 길은 모두 가린 뒤에 나갑니다: Qwen 호출(초안 검사·묻기), 가명으로 복사, 웹 AI용 가명 요약, Claude Code·Cursor MCP 응답.
내 PC 안에서만 쓰는 관련 문서 찾기·바뀐 이력·문서함·파일 관리자는 가리지 않습니다.

## 실행 (Windows)

1. Node.js 24 LTS(18+ 이면 앱은 뜨지만 AutoRAG 가 깔리지 않아 로컬 검색으로 동작), Python 3.11~3.12 권장(3.10+) 설치
2. 저장소 뿌리에서 `git lfs pull` (마스킹 모델 151MB를 받습니다. 안 받으면 정형 규칙만으로 가립니다)
3. `electrone_version\start.bat` 실행
   - 처음 한 번: `.venv` 를 만들고 `requirements.txt`(numpy·onnxruntime·tokenizers·pypdf)를 깔고, Electron 과 AutoRAG(`@autorag/librarian`)를 `npm install` 로 받습니다
   - 패키지가 덜 깔렸으면 `install-packages.bat` 으로 `.venv` 만 다시 깝니다(앱을 먼저 끄세요)
4. 설정 → 데이터 → **예시 자료 넣기** 로 `eval/live/내 문서` 를 넣어 볼 수 있습니다

키·주소는 `electrone_version\.env` 에 둡니다(`.env.example` 참고). `.env` 는 `.gitignore` 로 막혀 GitHub에 올라가지 않습니다. 앱 설정 화면에서 키를 넣으면 OS 암호화 저장소에 저장되고 `.env` 보다 먼저 씁니다.

### AutoRAG

`start.bat` 이 Node 24+ 를 확인하고 `@autorag/librarian`(2.17.0)을 이 폴더의 `node_modules` 에 깝니다. 따로 깔 때는 `setup-autorag.bat`(= `npm install`)을 실행합니다. 백엔드는 AutoRAG 를 상주 프로세스(`backend/autorag_daemon.mjs`)로 띄워 검색마다 CLI 를 새로 띄우지 않습니다. AutoRAG 가 없거나 실패하면 로컬 2-gram 검색으로 계속 동작합니다. 색인은 데이터 폴더의 `latest/`(원문 최신판)만 하고, 임베딩(Qwen3-Embedding-0.6B)은 내 PC에서 돕니다. 처음 색인할 때 임베딩 모델을 내려받느라 몇 분 걸립니다.

### 연결 폴더

파일 관리자에서 폴더를 연결하면 1분마다 새 파일을 넣습니다. 드라이브 전체(`D:\`)·`C:\Windows`·`Program Files`·`AppData`·사용자 폴더 전체는 연결할 수 없습니다. 연결을 끊으려면 왼쪽 폴더 목록에서 **우클릭 → 연결 끊기**를 누릅니다(앱 목록과 AutoRAG 색인에서만 빠지고 원본 파일은 그대로입니다).

## 폴더

```
electrone_version/
  app/            Electron 메인·preload·선택 글 도우미, ui/(화면)
  backend/        파이썬 서버 (저장소 루트 backend/ 를 복사해 '앱 > 검열 > Qwen' 으로 바꿈)
    maskmodel.py  ../mask_model/model_onnx 실행기 (ONNX int8)
    sources.py    한 번에 찾는 곳 · 연결 폴더 색인 상태 · 폴더 동기화
  AutoRAG-main/   AutoRAG 소스
  Pretendard-1.3.9/  화면 글꼴
  start.bat  install-packages.bat  setup-autorag.bat  requirements.txt  .env.example
```

데이터는 `%USERPROFILE%\DeskAssistant\data` 에 쌓입니다(`DESK_DATA_DIR` 로 바꿈). 예전 판(넣을 때 가려서 저장하던 데이터)이 있으면 처음 켤 때 가명표로 원문으로 옮깁니다.

## 시험

```
cd electrone_version
python -m unittest discover -s backend/tests
```

`test_mask_last.py` 는 Qwen 으로 나간 요청 본문에 실명·연락처가 없는지, 볼트·검색은 원문인지, 가명 요약·MCP 응답이 가려졌는지 확인합니다(외부 전송 없음).

## 한계

- 마스킹 모델 파일이 없거나(LFS 포인터) 패키지가 없으면 정형 규칙만으로 가립니다. 이때 호칭·명단 같은 단서 없는 이름은 놓칠 수 있습니다. 대신 문서를 넣을 때 찾은 이름을 가명표에 미리 올려 두어, 같은 이름이 나중에 단서 없이 나와도 가리고 보내기 전 검사가 잡습니다.
- "한 번에 찾는 곳" 중 내 PC 폴더·카카오톡 내보내기·메일(.eml)·Obsidian·AI 대화 내보내기·동기화된 클라우드 폴더는 폴더 연결로 바로 씁니다. Slack·Notion 등 나머지는 AutoRAG 데이터 소스 안내 문서로 연결합니다.
- 고른 글 자동 가져오기(Ctrl+Alt+K)는 Windows 전용입니다. 다른 OS에서는 링 아래 칸에 붙여 넣습니다.
