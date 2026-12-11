// Electron 본체 설치 도우미.
// 1) 새 npm이 설치 스크립트를 건너뛰면 electron/install.js 를 직접 실행한다.
// 2) 최신 Node에서 extract-zip 이 첫 파일만 풀고 조용히 멈추는 경우,
//    캐시에 받아 둔 zip 을 체크섬으로 확인한 뒤 OS 기본 tar(Windows 10+ 포함)로 직접 푼다.
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const pkgDir = path.join(root, 'node_modules', 'electron');
const dist = path.join(pkgDir, 'dist');
const { version } = require(path.join(pkgDir, 'package.json'));
const platform = process.platform;
const arch = process.arch;
const exeRel = { win32: 'electron.exe', darwin: 'Electron.app/Contents/MacOS/Electron', linux: 'electron' }[platform];
const zipName = `electron-v${version}-${platform}-${arch}.zip`;

function installed() {
  try {
    return fs.readFileSync(path.join(pkgDir, 'path.txt'), 'utf8') === exeRel && fs.existsSync(path.join(dist, exeRel));
  } catch { return false; }
}

function cacheRoots() {
  const roots = [];
  if (process.env.electron_config_cache) roots.push(process.env.electron_config_cache);
  if (platform === 'win32') roots.push(path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'electron', 'Cache'));
  else if (platform === 'darwin') roots.push(path.join(os.homedir(), 'Library', 'Caches', 'electron'));
  else roots.push(path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'electron'));
  return roots;
}

function findZip() {
  for (const r of cacheRoots()) {
    if (!fs.existsSync(r)) continue;
    const stack = [r];
    while (stack.length) {
      const d = stack.pop();
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) stack.push(p);
        else if (e.name === zipName) return p;
      }
    }
  }
  return null;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

if (installed()) {
  console.log('[DeskAssistant] Electron is already installed.');
  process.exit(0);
}

console.log('[DeskAssistant] Running Electron download step...');
spawnSync(process.execPath, [path.join(pkgDir, 'install.js')], { stdio: 'inherit', cwd: pkgDir });
if (installed()) {
  console.log('[DeskAssistant] Electron installed.');
  process.exit(0);
}

const zip = findZip();
if (!zip) {
  console.error(`[DeskAssistant] Could not find ${zipName} in the Electron cache. Check your internet connection and try again.`);
  process.exit(1);
}
const expected = require(path.join(pkgDir, 'checksums.json'))[zipName];
if (expected && sha256(zip) !== expected) {
  console.error('[DeskAssistant] The cached Electron zip is damaged. Delete it and try again:');
  console.error('  ' + zip);
  process.exit(1);
}
console.log('[DeskAssistant] Extracting Electron with the system tar...');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
let r = spawnSync('tar', ['-xf', zip, '-C', dist], { stdio: 'inherit' });
if (r.status !== 0 && platform === 'win32') {
  console.log('[DeskAssistant] tar failed, trying PowerShell Expand-Archive...');
  r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dist.replace(/'/g, "''")}' -Force`], { stdio: 'inherit' });
}
if (r.status !== 0 || !fs.existsSync(path.join(dist, exeRel))) {
  console.error('[DeskAssistant] Extraction failed. If antivirus blocked electron.exe, allow this folder and try again.');
  process.exit(1);
}
const td = path.join(dist, 'electron.d.ts');
if (fs.existsSync(td)) fs.renameSync(td, path.join(pkgDir, 'electron.d.ts'));
fs.writeFileSync(path.join(pkgDir, 'path.txt'), exeRel);
console.log('[DeskAssistant] Electron installed.');
