// The two floating buttons over a panel: "Reload" and "Open in browser". The panel fills the whole
// window, so they live in a small transparent view added above the panel's (panel-windows.ts),
// sized to the pill and its shadow only, so it never takes a click anywhere else. Its page is made
// here (no files, no protocol) and its preload (overlay-preload.cjs) reads the two clicks. Kept
// free of Electron so the tests run on Node alone.

/** What the buttons say (locales): the name is the accessible label, the hint the tooltip. */
export type OverlayLabels = {
  readonly reload: string;
  readonly reloadHint: string;
  readonly openInBrowser: string;
  readonly openInBrowserHint: string;
};

/** The pill: two 32px buttons with 2px between and 4px around, in pixels. */
export const PILL = { width: 74, height: 40 } as const;
/** The space around the pill that the view keeps for its shadow. */
export const SHADOW = 6;
/** The pill's distance from the right edge. */
export const MARGIN = 12;
/** Leave room for the chat composer's controls along the bottom edge. */
export const BOTTOM_INSET = 72;
/** The overlay view's size: the pill and the room for its shadow. */
export const OVERLAY_SIZE = { width: PILL.width + 2 * SHADOW, height: PILL.height + 2 * SHADOW } as const;

/** Place the pill above the bottom controls in the window's content area. */
export function overlayBounds(content: { readonly width: number; readonly height: number }): { x: number; y: number; width: number; height: number } {
  const { width, height } = OVERLAY_SIZE;
  return {
    x: Math.max(0, content.width - MARGIN - PILL.width - SHADOW),
    y: Math.max(0, content.height - BOTTOM_INSET - PILL.height - SHADOW),
    width,
    height,
  };
}

const escapeAttribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Feather-style strokes, drawn with the text colour so they follow the theme.
const RELOAD = '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>';
const BROWSER = '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>';

function button(action: "reload" | "browser", label: string, hint: string, icon: string): string {
  return `<button type="button" data-action="${action}" aria-label="${escapeAttribute(label)}" title="${escapeAttribute(hint)}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg></button>`;
}

/** The overlay's page: the pill, light or dark as the system is, on a transparent background. */
export function overlayHtml(labels: OverlayLabels): string {
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  :root { color-scheme: light dark; --bg: rgba(255,255,255,.94); --fg: #26252d; --line: rgba(38,37,45,.12); --hover: rgba(38,37,45,.09); }
  @media (prefers-color-scheme: dark) { :root { --bg: rgba(38,37,45,.94); --fg: #ffffff; --line: rgba(255,255,255,.14); --hover: rgba(255,255,255,.14); } }
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; user-select: none; }
  .pill {
    position: absolute; left: ${SHADOW}px; top: ${SHADOW}px; width: ${PILL.width}px; height: ${PILL.height}px; box-sizing: border-box;
    display: flex; align-items: center; justify-content: center; gap: 2px; padding: 4px;
    background: var(--bg); border: 1px solid var(--line); border-radius: 999px;
    box-shadow: 0 1px 4px rgba(0,0,0,.25);
  }
  button {
    display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 0;
    border-radius: 999px; background: transparent; color: var(--fg); cursor: pointer;
  }
  button:hover:not(:disabled) { background: var(--hover); }
  button:disabled { opacity: .45; cursor: default; }
  button:focus-visible { outline: 2px solid #6e1fff; outline-offset: -2px; }
</style></head>
<body><div class="pill">${button("reload", labels.reload, labels.reloadHint, RELOAD)}${button("browser", labels.openInBrowser, labels.openInBrowserHint, BROWSER)}</div></body></html>`;
}

/** The overlay's address: a data URL, so there is nothing to serve. */
export function overlayPage(labels: OverlayLabels): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(overlayHtml(labels))}`;
}
