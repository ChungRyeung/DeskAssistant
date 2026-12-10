// 화면(렌더러)에는 꼭 필요한 기능만 좁게 열어 준다. 파일 시스템·Node 는 직접 열지 않는다
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  config: () => ipcRenderer.invoke('desk:config'),
  openPath: (p) => ipcRenderer.invoke('desk:open-path', p),
  showInFolder: (p) => ipcRenderer.invoke('desk:show-in-folder', p),
  copy: (text) => ipcRenderer.invoke('desk:copy', text),
  pickFolder: () => ipcRenderer.invoke('desk:pick-folder'),
  pickFile: () => ipcRenderer.invoke('desk:pick-file'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  setKey: (key) => ipcRenderer.invoke('desk:set-key', key),
  keyStatus: () => ipcRenderer.invoke('desk:key-status'),
  reloadShortcuts: () => ipcRenderer.invoke('desk:reload-shortcuts'),
  showRing: () => ipcRenderer.invoke('desk:show-ring'),
  showMain: (payload) => ipcRenderer.invoke('desk:show-main', payload),
  closeRing: () => ipcRenderer.invoke('desk:close-ring'),
  onRingOpen: (fn) => ipcRenderer.on('desk:ring-open', (_e, p) => fn(p)),
  onRingHidden: (fn) => ipcRenderer.on('desk:ring-hidden', () => fn()),
  onOpen: (fn) => ipcRenderer.on('desk:open', (_e, p) => fn(p)),
});
