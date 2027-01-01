// @ts-check
'use strict';
// The only door between the page and the rest of the machine. The page gets three functions and nothing else:
// ask the office for something on its list, ask the desktop for one of a few things, and hear what happens.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('office', {
  platform: process.platform,
  /** @param {string} method @param {unknown[]} args */
  call: (method, args) => ipcRenderer.invoke('office:call', String(method), Array.isArray(args) ? args : []),
  /** @param {string} action @param {unknown[]} args */
  desk: (action, args) => ipcRenderer.invoke('office:desk', String(action), Array.isArray(args) ? args : []),
  /** @param {(ev: unknown) => void} fn */
  on: (fn) => { ipcRenderer.on('office:event', (_e, ev) => { try { fn(ev); } catch (err) { console.error(err); } }); },
});
