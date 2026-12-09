const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('sticky', {
  call: (action, payload = {}) => ipcRenderer.invoke('sticky:call', action, payload),
  onChange: callback => { const listener = () => callback(); ipcRenderer.on('sticky:changed', listener); return () => ipcRenderer.removeListener('sticky:changed', listener); }
});
