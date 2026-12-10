// DeskAssistant 메인 프로세스
// 1) 내 PC 안의 Python 서버(backend/server.py)를 띄우고, 이번 실행에서만 쓰는 토큰으로만 부른다
// 2) 전역 단축키로 지금 고른 글을 가져와 커서 옆에 액션 링을 띄운다
// 3) Qwen API 키는 OS 암호화 저장소(Windows DPAPI)에만 둔다. 설정 파일에는 쓰지 않는다
const {
  app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, clipboard, shell, dialog, screen, safeStorage, nativeImage, Notification,
} = require('electron');
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const readline = require('readline');
const crypto = require('crypto');

// 백엔드가 있는 폴더. 기본은 이 저장소. 개발할 때만 DESK_ROOT 로 다른 곳을 가리킨다
const ROOT = process.env.DESK_ROOT ? path.resolve(process.env.DESK_ROOT) : path.resolve(__dirname, '..');
const TOKEN = crypto.randomBytes(24).toString('base64url');
const state = { port: null, backend: null, main: null, ring: null, tray: null, sel: null, selWait: null, quitting: false };
const log = (...a) => console.log('[desk]', ...a);

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => showMain());

/* ───────── API 키: OS 암호화 저장소 ───────── */
const keyPath = () => path.join(app.getPath('userData'), 'qwen.key');
let keyInMemory = null;

function readKey() {
  if (keyInMemory) return keyInMemory;
  try {
    if (safeStorage.isEncryptionAvailable()) keyInMemory = safeStorage.decryptString(fs.readFileSync(keyPath()));
  } catch (_) { /* 저장된 키 없음 */ }
  return keyInMemory || process.env.QWEN_API_KEY || null;
}

function writeKey(key) {
  keyInMemory = key || null;
  try {
    if (!key) fs.rmSync(keyPath(), { force: true });
    else if (safeStorage.isEncryptionAvailable()) fs.writeFileSync(keyPath(), safeStorage.encryptString(key));
  } catch (e) { log('키 저장 실패', e.message); }
}

/* ───────── 백엔드 ───────── */
function pythonCandidates() {
  const list = [];
  if (process.env.DESK_PYTHON) list.push([process.env.DESK_PYTHON, []]);
  // 마스킹 모델에 필요한 패키지(onnxruntime 등)가 깔린 저장소 가상환경을 먼저 본다
  const venv = process.platform === 'win32'
    ? path.join(ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(ROOT, '.venv', 'bin', 'python3');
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

async function startBackend() {
  const py = findPython();
  if (!py) {
    dialog.showErrorBox('Python을 찾지 못했어요', 'Python 3.10 이상이 필요해요. 설치한 뒤 다시 실행해 주세요.');
    app.quit();
    return false;
  }
  const env = { ...process.env, DESK_TOKEN: TOKEN, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
  const key = readKey();
  if (key) env.QWEN_API_KEY = key;
  const args = [...py[1], path.join(ROOT, 'backend', 'server.py'), '--port', process.env.DESK_PORT || '0'];
  if (process.argv.includes('--seed') || process.env.DESK_SEED === '1') args.push('--seed');
  const child = spawn(py[0], args, { cwd: ROOT, env, windowsHide: true });
  state.backend = child;
  child.stderr.on('data', (d) => log('server:', d.toString().trim()));
  const lines = readline.createInterface({ input: child.stdout });
  return new Promise((resolve) => {
    let started = false;
    const stopped = (reason) => {
      if (state.quitting) return resolve(false);
      state.quitting = true;
      dialog.showErrorBox(started ? '내 PC 서버가 멈췄어요' : '내 PC 서버를 시작하지 못했어요', reason);
      resolve(false);
      app.quit();
    };
    child.once('error', (err) => stopped(err.message));
    child.once('exit', (code) => stopped(`종료 코드 ${code}. 앱을 다시 실행해 주세요.`));
    lines.on('line', (line) => {
      if (started || !line.startsWith('{')) return;
      try {
        const msg = JSON.parse(line);
        if (msg.ready === true && Number.isInteger(msg.port) && msg.port > 0 && msg.port <= 65535) {
          state.port = msg.port;
          started = true;
          resolve(true);
        }
      } catch (_) { /* 서버의 일반 출력 */ }
    });
  });
}

async function api(p, body) {
  const r = await fetch(`http://127.0.0.1:${state.port}${p}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Desk-Token': TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `요청 실패 (${r.status})`);
  return data;
}

/* ───────── 창 ───────── */
const webPreferences = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false };
const pageUrl = (name) => `http://127.0.0.1:${state.port}/${name}`;

function keepInsideApp(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url) && !url.startsWith(`http://127.0.0.1:${state.port}/`)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://127.0.0.1:${state.port}/`)) e.preventDefault();
  });
}

function createMain() {
  state.main = new BrowserWindow({
    width: 1360, height: 880, minWidth: 1000, minHeight: 660, show: false, backgroundColor: '#F4F5F7',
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
    // 링을 닫아도 검사 진행을 계속 받아야 하므로 숨겨진 창의 타이머를 늦추지 않는다
    webPreferences: { ...webPreferences, backgroundThrottling: false },
  });
  state.ring.setAlwaysOnTop(true, 'screen-saver');
  state.ring.loadURL(pageUrl('overlay.html'));
  state.ring.on('hide', () => { if (!state.ring.isDestroyed()) state.ring.webContents.send('desk:ring-hidden'); });
  state.ring.on('blur', async () => {
    const s = await api('/api/settings').catch(() => null);
    if (s?.ring?.close_on_blur !== false && state.ring.isVisible()) state.ring.hide();
  });
  keepInsideApp(state.ring);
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
  let buf = '';
  state.sel.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith('done') && state.selWait) { const w = state.selWait; state.selWait = null; w(line); }
    }
  });
  state.sel.on('exit', () => { state.sel = null; });
}

async function grabSelection() {
  if (!state.sel) return { text: '', app: '' };
  const before = clipboard.readText();
  const line = await new Promise((resolve) => {
    state.selWait = resolve;
    state.sel.stdin.write('copy\n');
    setTimeout(() => { if (state.selWait) { state.selWait = null; resolve(''); } }, 1800);
  });
  const [, seqBefore, seqAfter, title, flag] = line.split('\t');
  if (flag === 'terminal') return { text: '', app: title || '', terminal: true };
  if (!line || seqBefore === seqAfter) return { text: '', app: title || '' };
  const text = clipboard.readText();
  if (before) clipboard.writeText(before); // 원래 클립보드 글을 돌려놓는다
  return { text: text.trim(), app: title || '' };
}

async function openRing(run) {
  if (!state.ring) return;
  const pt = screen.getCursorScreenPoint();
  const sel = await grabSelection();
  const area = screen.getDisplayNearestPoint(pt).workArea;
  state.ring.setBounds(area);
  state.ring.show();
  state.ring.focus();
  state.ring.webContents.send('desk:ring-open', {
    text: sel.text, app: sel.app, terminal: !!sel.terminal, x: pt.x - area.x, y: pt.y - area.y, run,
  });
}

/* ───────── 단축키 ───────── */
async function registerShortcuts() {
  globalShortcut.unregisterAll();
  const s = await api('/api/settings').catch(() => null);
  const ring = s?.ring || {};
  const pairs = [
    [ring.hotkey || 'Control+Alt+K', () => openRing()],
    [ring.hotkey_check, () => openRing('check')],
    [ring.hotkey_ask, () => openRing('ask')],
    [ring.hotkey_dashboard, () => showMain({ route: 'check' })],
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

ipcMain.handle('desk:config', () => ({ token: TOKEN, port: state.port }));
ipcMain.handle('desk:open-path', async (_e, p) => {
  const abs = existing(p);
  if (!abs) return { error: '파일을 찾지 못했어요. 옮겨졌거나 지워졌을 수 있어요' };
  if (/\.(exe|bat|cmd|ps1|vbs|js|msi|lnk|scr|com)$/i.test(abs)) { shell.showItemInFolder(abs); return { ok: true }; }
  const err = await shell.openPath(abs);
  return err ? { error: err } : { ok: true };
});
ipcMain.handle('desk:show-in-folder', (_e, p) => { const abs = existing(p); if (abs) shell.showItemInFolder(abs); return { ok: !!abs }; });
ipcMain.handle('desk:copy', (_e, text) => { clipboard.writeText(String(text ?? '')); return true; });
ipcMain.handle('desk:pick-folder', async () => {
  const r = await dialog.showOpenDialog(state.main, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('desk:pick-file', async () => {
  const r = await dialog.showOpenDialog(state.main, { properties: ['openFile'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('desk:set-key', async (_e, key) => { writeKey(key); await api('/api/runtime-key', { key: key || '' }); return true; });
ipcMain.handle('desk:key-status', () => ({ saved: !!readKey(), secure: safeStorage.isEncryptionAvailable() }));
ipcMain.handle('desk:reload-shortcuts', () => registerShortcuts());
ipcMain.handle('desk:show-ring', () => { setTimeout(() => openRing(), 150); return true; });
ipcMain.handle('desk:show-main', (_e, payload) => { if (state.ring) state.ring.hide(); showMain(payload); return true; });
ipcMain.handle('desk:close-ring', () => { if (state.ring) state.ring.hide(); return true; });

/* ───────── 시작 ───────── */
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  if (process.platform === 'win32') app.setAppUserModelId('DeskAssistant'); // Windows 알림에 필요
  if (!(await startBackend())) return;
  createMain();
  createRing();
  startSelectionHelper();
  setInterval(watchJobs, 2000);
  const failed = await registerShortcuts();

  state.tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  state.tray.setToolTip('DeskAssistant · 개인정보 보호 켜짐');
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
      detail: '액션 링 화면에서 다른 조합으로 바꿔 주세요. 트레이 아이콘에서도 링을 띄울 수 있어요.',
    }), 1200);
  }
});

// 개발용: DESK_SHOT=<폴더> 로 띄우면 화면마다 PNG 를 남기고 끝낸다. DESK_SHOT_ROUTES=check,holds 처럼 고른다
async function screenshots(dir) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  fs.mkdirSync(dir, { recursive: true });
  // 사용자 화면을 가리지 않도록 화면 밖에 띄운다
  state.main.setBounds({ x: -6000, y: 0, width: 1360, height: 880 });
  state.main.showInactive();
  state.main.webContents.setBackgroundThrottling(false); // 화면 밖 창도 바로 다시 그리게
  await wait(Number(process.env.DESK_SHOT_BOOT) || 2500); // AutoRAG 상주 준비를 기다릴 때 늘린다
  const routes = (process.env.DESK_SHOT_ROUTES || 'check').split(',').filter(Boolean);
  for (const r of routes) {
    await state.main.webContents.executeJavaScript(`location.hash = ${JSON.stringify('#' + r)}`);
    await wait(Number(process.env.DESK_SHOT_WAIT) || 2500);
    const img = await state.main.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `main-${r.replace(/[^\w-]/g, '_')}.png`), img.toPNG());
  }
  if (process.env.DESK_SHOT_RING) {
    // 고른 글 가져오기(앞 창에 Ctrl+C)는 건너뛰고, 링도 화면 밖에 띄운다
    state.ring.setBounds({ x: -6000, y: 0, width: 1360, height: 880 });
    state.ring.showInactive();
    state.ring.webContents.send('desk:ring-open', { text: process.env.DESK_SHOT_RING, x: 560, y: 420 });
    await wait(1500);
    fs.writeFileSync(path.join(dir, 'ring.png'), (await state.ring.webContents.capturePage()).toPNG());
    if (process.env.DESK_SHOT_RUN) {
      await state.ring.webContents.executeJavaScript(`run(${JSON.stringify(process.env.DESK_SHOT_RUN)})`);
      await wait(Number(process.env.DESK_SHOT_RING_WAIT) || 2000);
      fs.writeFileSync(path.join(dir, 'ring-result.png'), (await state.ring.webContents.capturePage()).toPNG());
    }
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
