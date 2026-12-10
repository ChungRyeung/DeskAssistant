# DeskAssistant

내 문서를 검색하고, 초안을 최신 문서의 근거와 대조하고, 외부 AI와 공유할 글의 개인정보를 내 PC에서 가명으로 처리하는 데스크톱 앱입니다.

## Windows에서 실행

이 폴더의 **start.cmd**를 더블클릭하세요. Electron이 Python 서버를 시작하고 메인 창을 엽니다. 처음 사용할 때는 **문서함 → 문서 추가**에서 파일을 선택하거나 파일을 문서함에 끌어다 놓으세요. **설정**에서 예시 자료를 불러올 수도 있습니다. 앱을 완전히 종료하려면 작업 표시줄 트레이의 DeskAssistant 메뉴에서 **끝내기**를 선택하세요.

PowerShell에서는 아래 명령으로 실행할 수 있습니다. 빈 보관함에 예시 문서까지 채우려면 두 번째 명령을 사용하세요.

```powershell
.\start.cmd
.\start.cmd --seed
```

## 다른 PC에서 설정

Node.js 24 이상과 Python 3.11 또는 3.12를 설치한 뒤 이 폴더에서 실행하세요. 처음 두 명령은 앱 전용 Python 환경을 만들고 CPU 마스킹 런타임을 설치합니다. 실행기는 이 환경을 우선 사용하고, Electron 의존성이 없으면 잠금 파일로 설치합니다.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-masking.txt
.\start.cmd
```

## 기능과 데이터

- **마스킹**은 포함된 ONNX 모델과 패턴 규칙을 사용합니다. 설정 화면에서 현재 엔진을 확인할 수 있습니다. 모델 파일은 `mask_model/model_onnx`에 있고 같은 폴더의 `SHA256SUMS`로 확인할 수 있습니다.
- **문서 검색**은 AutoRAG 2.17.0으로 최신 문서의 본문을 색인합니다. 기본값은 Qwen3-Embedding-0.6B와 키워드 검색의 조합입니다. Windows에서 파일명 색인기의 실행 파일 잠금을 피하도록 Everything을 끄고, 별도의 KURE 모델 다운로드를 생략하도록 설정했습니다. 첫 색인에는 MinSync와 Qwen 임베딩 모델을 받기 위한 인터넷 연결이 필요할 수 있습니다. 그동안에는 내장 로컬 검색을 사용할 수 있고, 현재 검색 상태는 앱 상단에서 확인할 수 있습니다.
- **Qwen 판정·답변 생성**을 사용하려면 **설정**에 OpenAI 호환 API 주소, 모델 이름, API 키를 입력하세요. 키 없이도 문서 등록, 관련 문서 검색, 가명 처리를 사용할 수 있습니다.
- **저장 위치**는 기본적으로 `%USERPROFILE%\DeskAssistant`입니다. 다른 보관함을 사용하려면 실행 전에 `DESK_DATA_DIR`을 지정하세요. 프로그램과 한글 글꼴은 이 앱 폴더에 들어 있습니다.

## 회귀 테스트

```powershell
python -m unittest discover -s backend/tests
```

가상환경을 만들었다면 위 명령의 `python` 자리에 `.\.venv\Scripts\python.exe`를 사용하세요. 테스트는 예시 문서와 모의 Qwen 응답을 사용합니다.
