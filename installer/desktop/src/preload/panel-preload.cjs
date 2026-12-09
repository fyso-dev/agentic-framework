// @ts-check
// The panel's only reach into the app (D102, D104): the panel's instance switcher lists the
// app's environments, opens one, asks for the create form and goes back to the app's list. Plain data in and out; the main
// process answers only this window, and only while it shows an environment's own site.
// CommonJS and plain JS: a sandboxed preload gets neither ES modules nor type stripping.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fysoDesktop", {
  environments: () => ipcRenderer.invoke("fyso-panel:environments"),
  open: (/** @type {string} */ id) => ipcRenderer.invoke("fyso-panel:open", String(id)),
  create: () => ipcRenderer.invoke("fyso-panel:create"),
  recoverSession: () => ipcRenderer.invoke("fyso-panel:recover-session"),
  home: () => ipcRenderer.invoke("fyso-panel:home"),
});
