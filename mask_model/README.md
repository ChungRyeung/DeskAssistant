# mask_model — 로컬 마스킹 모델 (ONNX int8)

DeskAssistant가 글에서 개인정보 구간을 찾을 때 쓰는 모델이다. torch 없이 `onnxruntime + tokenizers + numpy`만으로 돈다.

| 파일 | 내용 |
|---|---|
| `model_onnx/model.int8.onnx` | 모델(151MB, Git LFS). 동적 int8 |
| `model_onnx/tokenizer.json` 외 | 토크나이저, 라벨(config.json), 판정 기준(thresholds.json: 보류 하한 0.01, 확정 기준 0.65) |
| `model_onnx/SHA256SUMS` | 파일 확인용 |
| `ner_onnx.py` | 런타임. `NerOnnx(model_dir).scan(text)` |
| `allow.py`, `allowlist.json` | 공개 기관·흔한 조직·공개 기업은 찾아도 통과 |
| `label_groups.json` | 59라벨 → 가릴 묶음(사람·조직·주소·연락처·계정·번호·비밀값) |
| `MODEL_CARD.md` | 학습 데이터, 점수, 한계 |

## 받기

```
git lfs install
git lfs pull          # 모델 파일을 받는다 (LFS 없이 받으면 133바이트짜리 포인터만 있다)
```

## 쓰기

```python
from ner_onnx import NerOnnx
m = NerOnnx("mask_model/model_onnx", groups="mask_model/label_groups.json", allow="mask_model/allowlist.json")
for f in m.scan("홍길동 대리에게 010-1234-5678로 연락"):
    print(f.kind, f.start, f.end, f.score, f.hold)
```

- 긴 글은 1,024토큰 창(겹침 128)으로 나눈다. 겹친 토큰은 창 가장자리에서 더 먼 창의 예측을 쓴다.
- 점수 = 구간에서 가장 약한 토큰의 개인정보 확률. 확정 기준 미만이면 `hold=True`(가리고 보류함으로).
- `scan(text, protect=[(시작, 끝), …])`: 이미 가명인 자리처럼 결과에서 뺄 구간.

## 바꾼 사실과 라이선스

- 바탕 모델 `skt/A.X-Encoder-base`(Apache-2.0)를 개인정보 구간 찾기로 파인튜닝한 뒤, ONNX로 내보내고(eager 주의) 동적 int8로 양자화했다.
- Apache-2.0 사본: `LICENSE-Apache-2.0.txt`. SK Telecom 이름·로고는 쓰지 않는다.
- 학습 데이터 표기: KDPII(CC BY 4.0), KLUE-NER(CC BY-SA 4.0). 자세한 것은 `MODEL_CARD.md` 7장.
