const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tv90Desktop', {
  isElectron: true,
  platform: process.platform,
  fetchText: (url) => ipcRenderer.invoke('tv90:fetchText', url),
  postJson: (url, body, contentType) => ipcRenderer.invoke('tv90:postJson', url, body, contentType),
  openExternal: (url) => ipcRenderer.invoke('tv90:openExternal', url),
  setFullscreen: (on) => ipcRenderer.invoke('tv90:setFullscreen', on),
  castDiscover: () => ipcRenderer.invoke('tv90:castDiscover'),
  castConnect: (device, syncContext) => ipcRenderer.invoke('tv90:castConnect', device, syncContext),
  castSend: (cmd, arg) => ipcRenderer.invoke('tv90:castSend', cmd, arg),
  castDisconnect: () => ipcRenderer.invoke('tv90:castDisconnect'),
  onCastEvent: (cb) => {
    const handler = (_ev, payload) => cb(payload);
    ipcRenderer.on('tv90:castEvent', handler);
    return () => ipcRenderer.removeListener('tv90:castEvent', handler);
  },
  onWebviewContextMenu: (cb) => {
    const handler = (_ev, pos) => cb(pos);
    ipcRenderer.on('tv90:webviewContextMenu', handler);
    return () => ipcRenderer.removeListener('tv90:webviewContextMenu', handler);
  },
  kidsOfflineGetManifest: () => ipcRenderer.invoke('tv90:kidsOfflineGetManifest'),
  kidsOfflineGetStatus: () => ipcRenderer.invoke('tv90:kidsOfflineGetStatus'),
  kidsOfflineStartSync: (options) => ipcRenderer.invoke('tv90:kidsOfflineStartSync', options),
  kidsOfflineStopSync: () => ipcRenderer.invoke('tv90:kidsOfflineStopSync'),
  kidsOfflineOpenDir: () => ipcRenderer.invoke('tv90:kidsOfflineOpenDir'),
  onKidsOfflineProgress: (cb) => {
    const handler = (_ev, payload) => cb(payload);
    ipcRenderer.on('tv90:kidsOfflineProgress', handler);
    return () => ipcRenderer.removeListener('tv90:kidsOfflineProgress', handler);
  },
});
