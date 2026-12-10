// @ts-check
// The window's whole reach into the app: environment ids, create and Biz commands in, plain data
// out. The main process validates every argument.
// CommonJS and plain JS because a sandboxed preload is not loaded by Node's module loader,
// so it gets neither ES modules nor TypeScript type stripping.
const { contextBridge, ipcRenderer } = require("electron");

/** @type {import("../shared/api.ts").FysoApi} */
const api = {
  macTitlebar: process.platform === "darwin",
  onWindowTitle: (listener) => {
    ipcRenderer.on("fyso:window-title", (_event, title) => listener(title));
  },
  panelToolbar: () => ipcRenderer.invoke("fyso:panel-toolbar"),
  onPanelToolbar: (listener) => {
    ipcRenderer.on("fyso:panel-toolbar", (_event, toolbar) => listener(toolbar));
  },
  returnToPanel: () => ipcRenderer.invoke("fyso:return-to-panel"),
  reloadPanel: () => ipcRenderer.invoke("fyso:reload-panel"),
  openPanelInBrowser: () => ipcRenderer.invoke("fyso:open-panel-in-browser"),
  switchPanel: (id) => ipcRenderer.invoke("fyso:switch-panel", String(id)),
  snapshot: () => ipcRenderer.invoke("fyso:snapshot"),
  texts: () => ipcRenderer.invoke("fyso:texts"),
  act: (kind, id) => ipcRenderer.invoke("fyso:act", kind, id),
  onSnapshot: (listener) => {
    ipcRenderer.on("fyso:snapshot", (_event, snapshot) => listener(snapshot));
  },
  onPassword: (listener) => {
    ipcRenderer.on("fyso:password", (_event, copy) => listener(copy));
  },
  onView: (listener) => {
    ipcRenderer.on("fyso:view", (_event, view) => listener(view));
  },
  createView: () => ipcRenderer.invoke("fyso:create-view"),
  create: (command) => ipcRenderer.invoke("fyso:create", command),
  onCreate: (listener) => {
    ipcRenderer.on("fyso:create-view", (_event, view) => listener(view));
  },
  bizView: () => ipcRenderer.invoke("fyso:biz-view"),
  biz: (command) => ipcRenderer.invoke("fyso:biz", command),
  onBiz: (listener) => {
    ipcRenderer.on("fyso:biz-view", (_event, view) => listener(view));
  },
  enginesView: () => ipcRenderer.invoke("fyso:engines-view"),
  engines: (command) => ipcRenderer.invoke("fyso:engines", command),
  onEngines: (listener) => {
    ipcRenderer.on("fyso:engines-view", (_event, view) => listener(view));
  },
  updateView: () => ipcRenderer.invoke("fyso:update-view"),
  update: (command) => ipcRenderer.invoke("fyso:update", command),
  onUpdate: (listener) => {
    ipcRenderer.on("fyso:update-view", (_event, view) => listener(view));
  },
};

contextBridge.exposeInMainWorld("fyso", api);
