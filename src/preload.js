'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('raha', {
  call: async (name, ...args) => {
    const r = await ipcRenderer.invoke('call', String(name), args);
    if (r.error) throw Object.assign(new Error(r.error), { code: r.code });
    return r.value;
  },
  on: (fn) => ipcRenderer.on('push', (_e, type, data) => fn(type, data)),
});
