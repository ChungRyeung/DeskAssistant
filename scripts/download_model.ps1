# Download the masking model into models/mask_model/ (Windows).
#
#   powershell -ExecutionPolicy Bypass -File scripts/download_model.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/download_model.ps1 -From C:\path\to\mask_model
#
# -From copies from a folder you already have, so nothing is downloaded.
# (ASCII only: Windows PowerShell 5.1 misreads UTF-8 files without BOM.)
param(
    [string]$From = "",
    [string]$Repo = "https://github.com/ChungRyeung/personal.git",
    [string]$Ref = "mask-s5"
)
$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $root "models\mask_model"
$weights = Join-Path $dest "model.int8.onnx"
$sha = "2875b55e376a2abfd8a126a82e85557f484737e228f51bec3475ca560cdd4bb9"
$files = @(
    "model_onnx\model.int8.onnx",
    "model_onnx\tokenizer.json",
    "model_onnx\config.json",
    "model_onnx\thresholds.json",
    "label_groups.json",
    "allowlist.json"
)

function Test-Model {
    foreach ($f in $files) {
        if (-not (Test-Path (Join-Path $dest (Split-Path -Leaf $f)))) { return $false }
    }
    return (Get-FileHash $weights -Algorithm SHA256).Hash -eq $sha
}

if (Test-Model) {
    Write-Host "Model already present: $dest (nothing to do)"
    exit 0
}

$tmp = $null
try {
    if ($From -eq "") {
        git lfs version | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "git-lfs is not installed. Run: winget install GitHub.GitLFS" }
        git lfs install | Out-Null
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ("mask-model-" + [Guid]::NewGuid().ToString("N"))
        $env:GIT_LFS_SKIP_SMUDGE = "1"
        git clone --quiet --depth 1 --branch $Ref $Repo $tmp
        if ($LASTEXITCODE -ne 0) { throw "git clone failed (check network and repository access)" }
        git -C $tmp lfs pull --include "mask_model/model_onnx/*.onnx"
        if ($LASTEXITCODE -ne 0) { throw "git lfs pull failed" }
        $From = Join-Path $tmp "mask_model"
    }

    New-Item -ItemType Directory -Force $dest | Out-Null
    foreach ($f in $files) {
        $src = Join-Path $From $f
        if (-not (Test-Path $src)) { throw "Missing file: $src" }
        Copy-Item $src $dest -Force
    }

    if ((Get-Item $weights).Length -lt 1MB) {
        throw "model.int8.onnx is only a Git LFS pointer. Run 'git lfs pull' in the source repository."
    }
    if (-not (Test-Model)) { throw "Checksum mismatch. Delete $dest and try again." }
    Write-Host "Model ready: $dest"
}
finally {
    $env:GIT_LFS_SKIP_SMUDGE = $null
    if ($tmp -and (Test-Path $tmp)) { Remove-Item $tmp -Recurse -Force }
}
