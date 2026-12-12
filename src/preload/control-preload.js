'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('ndz', {
  init: invoke('app:init'),
  ndiStatus: invoke('ndi:status'),
  ndiDownload: invoke('ndi:download'),
  add: invoke('feeds:add'),
  update: invoke('feeds:update'),
  remove: invoke('feeds:remove'),
  start: invoke('feeds:start'),
  stop: invoke('feeds:stop'),
  login: invoke('feeds:login'),
  click: invoke('feeds:click'),
  scroll: invoke('feeds:scroll'),
  type: invoke('feeds:type'),
  key: invoke('feeds:key'),
  command: invoke('feeds:command'),
  onChanged: (cb) => ipcRenderer.on('feeds:changed', (_e, snap) => cb(snap)),
  onPreview: (cb) => ipcRenderer.on('feeds:preview', (_e, p) => cb(p)),
});
