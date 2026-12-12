// @ts-check
// The floating buttons over a panel (src/main/panel-overlay.ts): their page is made by the main
// process and holds two buttons, so this preload only turns a click into the matching call. It
// exposes nothing to the page; the main process answers only this view.
// CommonJS and plain JS: a sandboxed preload gets neither ES modules nor type stripping.
const { ipcRenderer } = require("electron");

window.addEventListener("DOMContentLoaded", () => {
  /** @type {Record<string, () => Promise<unknown>>} */
  const actions = {
    reload: () => ipcRenderer.invoke("fyso:reload-panel"),
    browser: () => ipcRenderer.invoke("fyso:open-panel-in-browser"),
  };
  for (const button of document.querySelectorAll("button[data-action]")) {
    const control = /** @type {HTMLButtonElement} */ (button);
    control.addEventListener("click", () => {
      const act = actions[control.dataset.action ?? ""];
      if (!act) return;
      control.disabled = true;
      void act().finally(() => { control.disabled = false; });
    });
  }
});
