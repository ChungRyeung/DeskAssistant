#!/usr/bin/env bash
# Download the masking model into models/mask_model/ (macOS / Linux / Git Bash).
#
#   bash scripts/download_model.sh
#   bash scripts/download_model.sh /path/to/mask_model   # copy from a local folder, no download
set -euo pipefail

FROM="${1:-}"
REPO="${MASK_MODEL_REPO:-https://github.com/ChungRyeung/personal.git}"
REF="${MASK_MODEL_REF:-mask-s5}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/models/mask_model"
SHA="2875b55e376a2abfd8a126a82e85557f484737e228f51bec3475ca560cdd4bb9"
FILES="model_onnx/model.int8.onnx model_onnx/tokenizer.json model_onnx/config.json model_onnx/thresholds.json label_groups.json allowlist.json"

sha_of() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1
}

model_ok() {
  for f in $FILES; do [ -f "$DEST/$(basename "$f")" ] || return 1; done
  [ "$(sha_of "$DEST/model.int8.onnx")" = "$SHA" ]
}

if model_ok; then
  echo "Model already present: $DEST (nothing to do)"
  exit 0
fi

TMP=""
trap '[ -n "$TMP" ] && rm -rf "$TMP"' EXIT

if [ -z "$FROM" ]; then
  git lfs version >/dev/null 2>&1 || { echo "git-lfs is not installed (brew install git-lfs / apt install git-lfs)"; exit 1; }
  git lfs install >/dev/null
  TMP="$(mktemp -d)"
  GIT_LFS_SKIP_SMUDGE=1 git clone --quiet --depth 1 --branch "$REF" "$REPO" "$TMP/repo"
  git -C "$TMP/repo" lfs pull --include "mask_model/model_onnx/*.onnx"
  FROM="$TMP/repo/mask_model"
fi

mkdir -p "$DEST"
for f in $FILES; do
  [ -f "$FROM/$f" ] || { echo "Missing file: $FROM/$f"; exit 1; }
  cp "$FROM/$f" "$DEST/"
done

if head -c 40 "$DEST/model.int8.onnx" | grep -q "version https://git-lfs"; then
  echo "model.int8.onnx is only a Git LFS pointer. Run 'git lfs pull' in the source repository."
  exit 1
fi
model_ok || { echo "Checksum mismatch. Delete $DEST and try again."; exit 1; }
echo "Model ready: $DEST"
