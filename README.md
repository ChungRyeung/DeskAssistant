# DeskAssistant

## 개인정보 마스킹

외부 LLM 으로 보내기 직전에 개인정보를 내 PC 에서 가명으로 바꿉니다.

```
pip install -r requirements-masking.txt
git lfs pull
```

모델이 없어도 규칙 기반 마스킹으로 동작합니다. 설정과 동작은 [backend/masking/README.md](backend/masking/README.md).
