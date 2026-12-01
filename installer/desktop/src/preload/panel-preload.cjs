// @ts-check
// The panel window's only reach into the app (D102): the panel's instance switcher lists the
// app's environments, opens one and asks for the create form. Plain data in and out; the main
// process answers only this window, and only while it shows an environment's own site.
// CommonJS and plain JS: a sandboxed preload gets neither ES modules nor type stripping.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fysoDesktop", {
  environments: () => ipcRenderer.invoke("fyso-panel:environments"),
  open: (/** @type {string} */ id) => ipcRenderer.invoke("fyso-panel:open", String(id)),
  create: () => ipcRenderer.invoke("fyso-panel:create"),
});
