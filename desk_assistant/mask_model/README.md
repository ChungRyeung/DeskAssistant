# mask_model — 로컬 마스킹 모델 (ONNX int8)

DeskAssistant가 글에서 개인정보 구간을 찾을 때 쓰는 모델이다. torch 없이 `onnxruntime + tokenizers + numpy`만으로 돈다.

| 파일 | 내용 |
|---|---|
| `model_onnx/model.int8.onnx` | 모델(151MB, Git LFS). 동적 int8 |
| `model_onnx/tokenizer.json` 외 | 토크나이저, 라벨(config.json), 판정 기준(thresholds.json: 보류 하한 0.01, 확정 기준 0.65) |
| `model_onnx/SHA256SUMS` | 파일 확인용 |
| `allowlist.json` | 공개 기관·흔한 조직·공개 기업은 찾아도 통과 |
| `label_groups.json` | 59라벨 → 가릴 묶음(사람·조직·주소·연락처·계정·번호·비밀값) |
| `MODEL_CARD.md` | 학습 데이터, 점수, 한계 |

## 받기

```
git lfs install
git lfs pull          # 모델 파일을 받는다 (LFS 없이 받으면 133바이트짜리 포인터만 있다)
```

## 쓰기

불러오기와 추론은 `backend/masking/` 이 한다. 설정과 사용법은 `backend/masking/README.md`.

```python
from masking import MaskConfig, ModelMasker   # backend/ 에서
m = ModelMasker(MaskConfig.from_env())
for s in m.detect("홍길동 대리에게 010-1234-5678로 연락"):
    print(s.label, s.start, s.end, s.score, s.type_share)
```

- 긴 글은 1,024토큰 창(겹침 128)으로 나눈다.
- 점수 = 구간에서 가장 약한 토큰의 개인정보 확률. 백엔드는 확정 기준(0.65) 미만이거나 유형이 애매하면(`type_ambiguity`) 가리고 보류함으로 보낸다.

## 바꾼 사실과 라이선스

- 바탕 모델 `skt/A.X-Encoder-base`(Apache-2.0)를 개인정보 구간 찾기로 파인튜닝한 뒤, ONNX로 내보내고(eager 주의) 동적 int8로 양자화했다.
- Apache-2.0 사본: `LICENSE-Apache-2.0.txt`. SK Telecom 이름·로고는 쓰지 않는다.
- 학습 데이터 표기: KDPII(CC BY 4.0), KLUE-NER(CC BY-SA 4.0). 자세한 것은 `MODEL_CARD.md` 7장.
