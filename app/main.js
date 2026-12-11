// DeskAssistant 메인 프로세스
// 흐름: 앱 > 검열 > Qwen. 내 PC 안에서는 원문을 쓰고, Qwen·외부 AI로 나가는 글만 보내기 직전에 가린다.
// 1) 내 PC 안의 Python 서버(backend/server.py)를 띄우고, 이번 실행에서만 쓰는 토큰으로만 부른다
// 2) 전역 단축키로 지금 고른 글을 가져와 커서 옆에 액션 링을 띄운다
// 3) Qwen API 키는 .env 나 OS 암호화 저장소(Windows DPAPI)에만 둔다. 설정 파일에는 쓰지 않는다
const {
  app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, clipboard, shell, dialog, screen, safeStorage, nativeImage, Notification,
} = require('electron');
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');

const ROOT = process.env.DESK_ROOT ? path.resolve(process.env.DESK_ROOT) : path.resolve(__dirname, '..');
const TOKEN = crypto.randomBytes(24).toString('base64url');
const state = { port: 8770, backend: null, main: null, ring: null, tray: null, sel: null, selWait: null, quitting: false, lastSel: null, escHeld: false };
const log = (...a) => console.log('[desk]', ...a);

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => showMain());

/* ───────── API 키: OS 암호화 저장소 (없으면 .env) ───────── */
const keyPath = () => path.join(app.getPath('userData'), 'qwen.key');
let keyInMemory = null;

function savedKey() {
  if (keyInMemory) return keyInMemory;
  try {
    if (safeStorage.isEncryptionAvailable() && fs.existsSync(keyPath())) keyInMemory = safeStorage.decryptString(fs.readFileSync(keyPath()));
  } catch (_) { /* 저장된 키 없음 */ }
  return keyInMemory;
}

function writeKey(key) {
  keyInMemory = key || null;
  try {
    if (!key) fs.rmSync(keyPath(), { force: true });
    else if (safeStorage.isEncryptionAvailable()) fs.writeFileSync(keyPath(), safeStorage.encryptString(key));
  } catch (e) { log('키 저장 실패', e.message); }
}

function envFileHasKey() {
  try { return /^\s*QWEN_API_KEY\s*=\s*\S+/m.test(fs.readFileSync(path.join(ROOT, '.env'), 'utf8')); } catch (_) { return false; }
}

/* ───────── 백엔드 ───────── */
function pythonCandidates() {
  const list = [];
  if (process.env.DESK_PYTHON) list.push([process.env.DESK_PYTHON, []]);
  // 마스킹 모델 패키지(onnxruntime 등)가 깔린 가상환경을 먼저 본다
  const venv = process.platform === 'win32' ? path.join(ROOT, '.venv', 'Scripts', 'python.exe') : path.join(ROOT, '.venv', 'bin', 'python3');
  if (fs.existsSync(venv)) list.push([venv, []]);
  if (process.platform === 'win32') list.push(['py', ['-3']], ['python', []]);
  list.push(['python3', []]);
  return list;
}

function findPython() {
  for (const [cmd, pre] of pythonCandidates()) {
    const r = spawnSync(cmd, [...pre, '-c', 'import sys;print(sys.version_info>=(3,10))'], { encoding: 'utf8', windowsHide: true });
    if (r.status === 0 && r.stdout.trim() === 'True') return [cmd, pre];
  }
  return null;
}

function freePort(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(freePort(port + 1)));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(port)));
  });
}

async function startBackend() {
  const py = findPython();
  if (!py) {
    dialog.showErrorBox('Python을 찾지 못했어요', 'Python 3.10 이상이 필요해요. 설치한 뒤 start.bat 으로 다시 실행해 주세요.');
    app.quit();
    return false;
  }
  state.port = await freePort(Number(process.env.DESK_PORT) || 8770);
  const env = { ...process.env, DESK_TOKEN: TOKEN, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
  const key = savedKey();
  if (key) env.QWEN_API_KEY = key; // 화면에서 저장한 키가 .env 키보다 먼저
  const args = [...py[1], path.join(ROOT, 'backend', 'server.py'), '--port', String(state.port)];
  if (process.argv.includes('--seed') || process.env.DESK_SEED === '1') args.push('--seed');
  state.backend = spawn(py[0], args, { cwd: ROOT, env, windowsHide: true });
  state.backend.stderr.on('data', (d) => log('server:', d.toString().trim()));
  state.backend.on('exit', (code) => {
    log('server exit', code);
    if (!state.quitting) dialog.showErrorBox('내 PC 서버가 멈췄어요', `종료 코드 ${code}. 앱을 다시 실행해 주세요.`);
  });
  return new Promise((resolve) => {
    let out = '';
    const timer = setTimeout(() => resolve(true), 25000);
    state.backend.stdout.on('data', (d) => {
      out += d.toString();
      if (/"ready":\s*true/.test(out)) { clearTimeout(timer); resolve(true); }
    });
  });
}

async function api(p, body) {
  const r = await fetch(`http://127.0.0.1:${state.port}${p}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Desk-Token': TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

/* ───────── 창 ───────── */
const webPreferences = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false };
const pageUrl = (name) => `http://127.0.0.1:${state.port}/${name}`;

function keepInsideApp(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://127.0.0.1:${state.port}/`)) e.preventDefault();
  });
}

function createMain() {
  state.main = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1100, minHeight: 700, show: false, backgroundColor: '#F4F5F7',
    title: 'DeskAssistant', icon: path.join(__dirname, 'assets', 'icon.png'), autoHideMenuBar: true, webPreferences,
  });
  state.main.loadURL(pageUrl('index.html'));
  state.main.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) state.main.show(); });
  state.main.on('close', (e) => { if (!state.quitting) { e.preventDefault(); state.main.hide(); } });
  keepInsideApp(state.main);
}

function createRing() {
  state.ring = new BrowserWindow({
    show: false, frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false, fullscreenable: false, focusable: true,
    webPreferences: { ...webPreferences, backgroundThrottling: false },
  });
  state.ring.setAlwaysOnTop(true, 'screen-saver');
  state.ring.loadURL(pageUrl('overlay.html'));
  state.ring.on('show', () => holdEscape(true));
  state.ring.on('hide', () => {
    holdEscape(false);
    if (!state.ring.isDestroyed()) state.ring.webContents.send('desk:ring-hidden');
  });
  state.ring.on('blur', async () => {
    const s = await api('/api/settings').catch(() => null);
    if (s?.ring?.close_on_blur !== false && state.ring.isVisible()) state.ring.hide();
  });
  keepInsideApp(state.ring);
}

// 링이 떠 있는 동안만 Esc 를 전역 단축키로 잡는다. 링 창이 앞 창이 되지 못해도(아래 focusRing 참고)
// Esc 는 링으로 온다. 링에서는 폴더 안이면 한 단계 위로, 아니면 닫는다.
function holdEscape(on) {
  if (on && !state.escHeld) {
    try {
      state.escHeld = globalShortcut.register('Escape', () => {
        if (state.ring && state.ring.isVisible()) state.ring.webContents.send('desk:ring-escape');
      });
    } catch (_) { state.escHeld = false; }
  } else if (!on && state.escHeld) {
    globalShortcut.unregister('Escape');
    state.escHeld = false;
  }
}

// Windows 는 앞 창이 아닌 프로세스가 창을 앞으로 가져오는 것을 막는다. 고른 글을 가져오려고 도우미가
// 앞 창에 Ctrl+C 를 보낸 뒤에는 이 앱이 '마지막 입력을 받은 프로세스'가 아니어서 focus() 가 무시되고,
// 링은 보이지만 키 입력(Esc·숫자·화살표·붙여 넣기 칸)은 원래 앱으로 간다. 그래서 도우미가 대신 앞으로 가져온다.
async function focusRing() {
  state.ring.focus();
  if (process.platform === 'win32' && state.sel && !state.ring.isFocused()) {
    const h = state.ring.getNativeWindowHandle();
    const hwnd = h.length >= 8 ? h.readBigUInt64LE(0) : BigInt(h.readUInt32LE(0));
    await helper(`focus\t${hwnd}`, 'focus', 800);
    state.ring.focus();
  }
  state.ring.webContents.focus();
}

function showMain(payload) {
  if (!state.main) return;
  state.main.show();
  state.main.focus();
  if (payload) state.main.webContents.send('desk:open', payload);
}

/* ───────── 고른 글 가져오기 (Windows) ───────── */
// selection.ps1 이 앞 창에 Ctrl+C 를 보내고 클립보드 번호가 바뀌었는지 알려 준다.
// 터미널이면 Ctrl+C 가 실행 중인 명령을 끊으므로 보내지 않는다
function startSelectionHelper() {
  if (process.platform !== 'win32') return;
  state.sel = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'selection.ps1')], { windowsHide: true });
  state.waits = { done: [], keys: [], up: [], focus: [] };
  let buf = '';
  state.sel.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      const kind = line.startsWith('done') ? 'done' : line.startsWith('keys-') ? 'keys' : line.startsWith('focus-') ? 'focus'
        : line.trim() === 'up' ? 'up' : null;
      if (kind && state.waits[kind].length) state.waits[kind].shift()(line);
    }
  });
  state.sel.on('exit', () => { state.sel = null; });
}

function helper(cmd, kind, timeout) {
  return new Promise((resolve) => {
    if (!state.sel) return resolve('');
    let done = false;
    const fn = (line) => { if (!done) { done = true; resolve(line); } };
    state.waits[kind].push(fn);
    state.sel.stdin.write(`${cmd}\n`);
    setTimeout(() => {
      if (done) return;
      done = true;
      const q = state.waits[kind];
      const at = q.indexOf(fn);
      if (at >= 0) q.splice(at, 1);
      resolve('');
    }, timeout);
  });
}

async function grabSelection() {
  if (!state.sel) return { text: '', app: '', proc: '' };
  const before = clipboard.readText();
  const line = await helper('copy', 'done', 1800);
  const [, seqBefore, seqAfter, title, flag, proc] = line.split('\t');
  if (flag === 'terminal') return { text: '', app: title || '', proc: proc || '', terminal: true };
  if (!line || seqBefore === seqAfter) return { text: '', app: title || '', proc: proc || '' };
  const text = clipboard.readText();
  if (before) clipboard.writeText(before); // 원래 클립보드 글을 돌려놓는다
  return { text: text.trim(), app: title || '', proc: proc || '' };
}

// Electron 표기(Control+Shift+S) → SendKeys 표기(^+s)
function toSendKeys(accel) {
  const MOD = { control: '^', ctrl: '^', commandorcontrol: '^', shift: '+', alt: '%', option: '%' };
  const NAMED = {
    enter: '{ENTER}', return: '{ENTER}', tab: '{TAB}', esc: '{ESC}', escape: '{ESC}', space: ' ', backspace: '{BS}',
    delete: '{DEL}', insert: '{INS}', up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}',
    home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}',
  };
  let mods = '';
  let key = '';
  for (const part of String(accel || '').split('+').map((x) => x.trim()).filter(Boolean)) {
    const low = part.toLowerCase();
    if (MOD[low]) mods += MOD[low];
    else if (NAMED[low]) key = NAMED[low];
    else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(low)) key = `{${part.toUpperCase()}}`;
    else if (part.length === 1) key = '+^%~(){}[]'.includes(part) ? `{${part}}` : part.toLowerCase();
  }
  return key ? mods + key : '';
}

async function sendKeysToFront(spec) {
  if (state.ring) state.ring.hide();
  await new Promise((r) => setTimeout(r, 150)); // 링이 사라지고 앞 창으로 초점이 돌아갈 때까지
  const r = await helper(`keys\t${spec}`, 'keys', 4000);
  return r === 'keys-ok';
}

async function openRing(run) {
  if (!state.ring) return;
  const pt = screen.getCursorScreenPoint();
  const sel = await grabSelection();
  state.lastSel = sel;
  const area = screen.getDisplayNearestPoint(pt).workArea;
  state.ring.setBounds(area);
  state.ring.show();
  state.ring.webContents.send('desk:ring-open', {
    text: sel.text, app: sel.app, proc: sel.proc, terminal: !!sel.terminal,
    x: pt.x - area.x, y: pt.y - area.y, w: area.width, h: area.height, run,
  });
  await focusRing();
  const s = await api('/api/settings').catch(() => null);
  if (!run && s?.ring?.hold_to_show && state.sel) {
    // 단축키를 뗄 때 커서 아래 버블을 실행한다
    helper('waitup', 'up', 16000).then((line) => {
      if (line && state.ring && state.ring.isVisible()) state.ring.webContents.send('desk:ring-release');
    });
  }
}

/* ───────── 단축키 ───────── */
async function registerShortcuts() {
  globalShortcut.unregisterAll();
  const s = await api('/api/settings').catch(() => null);
  const ring = s?.ring || {};
  state.escHeld = false; // unregisterAll 이 링의 Esc 도 풀었다
  if (state.ring && state.ring.isVisible()) holdEscape(true);
  const pairs = [
    [ring.hotkey || 'Control+Alt+K', () => openRing()],
    [ring.hotkey_check, () => openRing('check')],
    [ring.hotkey_ask, () => openRing('ask')],
    [ring.hotkey_dashboard, () => showMain()],
  ];
  const failed = [];
  for (const [acc, fn] of pairs) {
    if (!acc) continue;
    try { if (!globalShortcut.register(acc, fn)) failed.push(acc); } catch (_) { failed.push(acc); }
  }
  return failed;
}

/* ───────── 링에서 시작한 검사가 끝나면 알림 ───────── */
const KO = { BLOCKED: '보내지 않음', CONFLICT: '충돌', OUTDATED_REF: '구버전', NO_EVIDENCE: '근거 없음', RETRIEVAL_ONLY: '근거만', NORMAL: '정상' };
const notified = new Set();
const bootAt = Date.now() / 1000;

async function watchJobs() {
  try {
    const jobs = await api('/api/jobs?limit=10');
    for (const j of Array.isArray(jobs) ? jobs : []) {
      if (j.origin !== 'ring' || j.status === 'running' || j.seen || notified.has(j.id) || (j.finished || 0) < bootAt) continue;
      if (state.ring && state.ring.isVisible()) continue; // 링이 열려 있으면 링이 직접 보여 준다
      notified.add(j.id);
      if (!Notification.isSupported()) continue;
      const parts = Object.keys(KO).filter((k) => j.summary && j.summary[k]).map((k) => `${KO[k]} ${j.summary[k]}`);
      const n = new Notification({
        title: `검사 끝 · ${j.title || ''}`,
        body: j.status === 'done' ? (parts.join(' · ') || '쟁점 없음') : '검사하지 못했어요 · 눌러서 보기',
      });
      n.on('click', () => showMain({ job: j.id }));
      n.show();
    }
  } catch (_) { /* 서버가 아직 준비 중 */ }
}

/* ───────── 화면에 열어 주는 기능 ───────── */
function existing(p) {
  if (typeof p !== 'string' || !p) return null;
  const abs = path.resolve(p);
  return fs.existsSync(abs) ? abs : null;
}

ipcMain.handle('desk:config', () => ({ token: TOKEN, port: state.port, platform: process.platform }));
ipcMain.handle('desk:open-path', async (_e, p) => {
  const abs = existing(p);
  if (!abs) return { error: '파일을 찾지 못했어요. 옮겨졌거나 지워졌을 수 있어요' };
  if (/\.(exe|bat|cmd|ps1|vbs|js|msi|lnk|scr|com)$/i.test(abs)) { shell.showItemInFolder(abs); return { ok: true }; }
  const err = await shell.openPath(abs);
  return err ? { error: err } : { ok: true };
});
ipcMain.handle('desk:show-in-folder', (_e, p) => { const abs = existing(p); if (abs) shell.showItemInFolder(abs); return { ok: !!abs }; });
ipcMain.handle('desk:trash', async (_e, list) => {
  const done = [];
  for (const p of Array.isArray(list) ? list : []) {
    const abs = existing(p);
    if (!abs) continue;
    try { await shell.trashItem(abs); done.push(abs); } catch (_) { /* 건너뜀 */ }
  }
  return { trashed: done };
});
ipcMain.handle('desk:copy', (_e, text) => { clipboard.writeText(String(text ?? '')); return true; });
ipcMain.handle('desk:open-external', (_e, url) => { if (/^https?:\/\//.test(String(url))) { shell.openExternal(url); return true; } return false; });
ipcMain.handle('desk:open-target', async (_e, p) => {
  const abs = existing(p);
  if (!abs) return { error: '경로를 찾지 못했어요' };
  if (state.ring) state.ring.hide();
  const err = await shell.openPath(abs);
  return err ? { error: err } : { ok: true };
});
ipcMain.handle('desk:send-keys', async (_e, accel) => {
  if (process.platform !== 'win32') return { error: 'Windows에서만 키 입력을 보낼 수 있어요' };
  const spec = toSendKeys(accel);
  if (!spec) return { error: '키 표기를 읽지 못했어요 (예: Control+Shift+S)' };
  return (await sendKeysToFront(spec)) ? { ok: true } : { error: '키 입력을 보내지 못했어요' };
});
ipcMain.handle('desk:paste-text', async (_e, text) => {
  const before = clipboard.readText();
  clipboard.writeText(String(text ?? ''));
  if (process.platform !== 'win32') return { ok: true, copied: true };
  const ok = await sendKeysToFront('^v');
  setTimeout(() => { if (before) clipboard.writeText(before); }, 700);
  return ok ? { ok: true } : { ok: true, copied: true };
});
ipcMain.handle('desk:pick-folder', async () => {
  const r = await dialog.showOpenDialog(state.main, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('desk:pick-file', async () => {
  const r = await dialog.showOpenDialog(state.main, { properties: ['openFile', 'multiSelections'] });
  return r.canceled ? null : r.filePaths;
});
ipcMain.handle('desk:set-key', async (_e, key) => { writeKey(key); await api('/api/runtime-key', { key: key || '' }); return true; });
ipcMain.handle('desk:key-status', () => ({ saved: !!savedKey(), env: envFileHasKey(), secure: safeStorage.isEncryptionAvailable() }));
ipcMain.handle('desk:reload-shortcuts', () => registerShortcuts());
ipcMain.handle('desk:show-ring', () => { setTimeout(() => openRing(), 150); return true; });
ipcMain.handle('desk:show-main', (_e, payload) => { if (state.ring) state.ring.hide(); showMain(payload); return true; });
ipcMain.handle('desk:close-ring', () => { if (state.ring) state.ring.hide(); return true; });

/* ───────── 시작 ───────── */
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  if (process.platform === 'win32') app.setAppUserModelId('DeskAssistant');
  if (!(await startBackend())) return;
  createMain();
  createRing();
  startSelectionHelper();
  setInterval(watchJobs, 2000);
  const failed = await registerShortcuts();

  state.tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  state.tray.setToolTip('DeskAssistant · 개인정보 보호 켜짐 (보내기 직전에 가림)');
  state.tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'DeskAssistant 열기', click: () => showMain() },
    { label: '액션 링 띄우기', click: () => setTimeout(() => openRing(), 150) },
    { label: '보류함', click: () => showMain({ route: 'holds' }) },
    { type: 'separator' },
    { label: '끝내기', click: () => { state.quitting = true; app.quit(); } },
  ]));
  state.tray.on('click', () => showMain());

  if (process.env.DESK_SHOT) return screenshots(process.env.DESK_SHOT);
  if (failed.length) {
    setTimeout(() => dialog.showMessageBox({
      type: 'warning',
      message: `단축키 ${failed.join(', ')}를 다른 프로그램이 쓰고 있어 등록하지 못했어요.`,
      detail: '액션 링 설정에서 다른 조합으로 바꿔 주세요. 트레이 아이콘에서도 링을 띄울 수 있어요.',
    }), 1200);
  }
});

// 개발용: DESK_SHOT=<폴더> 로 띄우면 화면마다 PNG 를 남기고 끝낸다. DESK_SHOT_ROUTES=check,holds
async function screenshots(dir) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  fs.mkdirSync(dir, { recursive: true });
  state.main.setBounds({ x: -6000, y: 0, width: 1440, height: 900 });
  state.main.showInactive();
  state.main.webContents.setBackgroundThrottling(false);
  await wait(Number(process.env.DESK_SHOT_BOOT) || 2500);
  const routes = (process.env.DESK_SHOT_ROUTES || 'check').split(',').filter(Boolean);
  for (const r of routes) {
    await state.main.webContents.executeJavaScript(`location.hash = ${JSON.stringify('#' + r)}`);
    await wait(Number(process.env.DESK_SHOT_WAIT) || 2500);
    const img = await state.main.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `main-${r.replace(/[^\w-]/g, '_')}.png`), img.toPNG());
  }
  state.quitting = true;
  app.quit();
}

app.on('window-all-closed', (e) => e.preventDefault());
app.on('before-quit', () => {
  state.quitting = true;
  globalShortcut.unregisterAll();
  if (state.sel) state.sel.kill();
  if (state.backend) state.backend.kill();
});
