// @ts-check
// The panel's only reach into the app (D102, D104): the panel's instance switcher lists the
// app's environments, opens one, asks for the create form and goes back to the app's list. Plain data in and out; the main
// process answers only this window, and only while it shows an environment's own site.
// CommonJS and plain JS: a sandboxed preload gets neither ES modules nor type stripping.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fysoDesktop", {
  watchAppearance: (/** @type {(value: unknown) => void} */ receive) => {
    const refresh = () => void ipcRenderer.invoke("fyso-panel:appearance").then(receive).catch(() => {});
    ipcRenderer.on("fyso:appearance-changed", refresh);
    refresh();
    return () => { ipcRenderer.removeListener("fyso:appearance-changed", refresh); };
  },
  setAppearance: (/** @type {string} */ key, /** @type {string} */ value) => ipcRenderer.invoke("fyso:appearance", key, value),
  environments: () => ipcRenderer.invoke("fyso-panel:environments"),
  open: (/** @type {string} */ id) => ipcRenderer.invoke("fyso-panel:open", String(id)),
  create: () => ipcRenderer.invoke("fyso-panel:create"),
  recoverSession: () => ipcRenderer.invoke("fyso-panel:recover-session"),
  home: () => ipcRenderer.invoke("fyso-panel:home"),
});
