# 마스킹

외부 LLM(Qwen)으로 보내기 직전에 개인정보를 가명(`인물_A`, `전화_1` …)으로 바꾼다.

## 설치

Python 3.12 에서 확인했다.

```
pip install -r requirements-masking.txt
git lfs pull      # 저장소의 mask_model/ 모델(약 150MB)을 받는다
```

- `models/mask_model/` 에 모델이 있으면 그것을 쓰고, 없으면 저장소의 `mask_model/` 을 쓴다.
- 저장소 밖에서 받으려면 `scripts/download_model.ps1` (Windows) / `scripts/download_model.sh`. `models/` 는 커밋하지 않는다.
- Git LFS 가 필요하다: `winget install GitHub.GitLFS` / `brew install git-lfs` / `apt install git-lfs`

## 설정 (환경변수)

| 이름 | 기본값 | 뜻 |
|---|---|---|
| `MASK_MODEL_ENABLED` | `1` | `0` 이면 규칙(정규식)으로만 가린다. 마스킹 자체는 꺼지지 않는다 |
| `MASK_MODEL_DIR` | `models/mask_model`, 없으면 `mask_model` | 모델 폴더 |
| `MASK_DEVICE` | `cpu` | `cuda` 는 `onnxruntime-gpu` 필요. 못 쓰면 CPU (GPU 는 시험하지 않음) |
| `MASK_THREADS` | `4` | CPU 스레드 수 |

예시는 `.env.masking.example`. 이 패키지는 `.env` 파일을 읽지 않으므로 환경변수로 넣는다.

## 쓰기

LLM 호출 직전:

```python
from masking import MaskSession

session = MaskSession()               # 요청 하나에 하나
response = post(session.mask_body(body))
answer = response["choices"][0]["message"]["content"]
show_to_user(session.restore(answer))  # 화면 표시용으로만
```

글 하나만 가릴 때:

```python
from masking import get_masker

masked, mapping = get_masker().mask("김민수 팀장에게 010-1234-5678로 연락")
# mapping = {"인물_A": "김민수", "전화_1": "010-1234-5678"}
```

## 동작

1. `messages` 의 내용을 가린다. 내용이 JSON 문자열이면 값만 바꾸고 구조와 `S1` 같은 식별자는 둔다. 시스템 프롬프트는 정형 정보만 가린다.
2. 모델이 이름·회사·주소 등을 찾고, 규칙이 주민번호·카드·전화·이메일·계좌·키를 함께 찾는다.
3. 모델이 없거나, 불러오기나 추론에 실패하면 경고 로그를 남기고 규칙만으로 가린다.
4. 가리기 자체가 실패하면 `MaskingError` 를 던지고 요청을 보내지 않는다.
5. 가명 ↔ 원문 매핑은 `MaskSession` 객체의 메모리에만 있다. 로그·파일에 쓰지 않는다.

## 테스트

```
python -m unittest discover -s backend/tests -p "test_masking*.py" -v
```

외부 API 는 가짜로 바꾸고, 전송되는 본문에 원문 개인정보가 없는지 확인한다. 모델이 없으면 모델 테스트는 건너뛴다.

## 한계

- 가리기가 완전하지 않다. 모델도 놓치는 것이 있다.
- 규칙만 모드는 호칭(`팀장`, `님` …)이나 항목명(`담당자:`) 단서가 없는 이름과 회사 이름을 놓친다.
- 모델 기준이 낮아(0.01) 개인정보가 아닌 말도 가릴 수 있다.
- 날짜·도시 이름·URL·IP 는 가리지 않는다.
- `messages` 밖의 필드와 이미지는 가리지 않는다.
- 스트리밍 응답 조각에는 복원을 바로 쓸 수 없다. 다 모은 뒤 복원한다.
- 긴 글은 느리다 (1,000자당 약 0.3초).

## 모델 출처

`github.com/ChungRyeung/personal` 의 `mask_model` (태그 `mask-s5`). 바탕 모델 `skt/A.X-Encoder-base` (Apache-2.0), 학습 데이터 KDPII (CC BY 4.0), KLUE-NER (CC BY-SA 4.0). 대회 전에 만든 모델이다.
