// @ts-check
// The toolbar's environment selector (app.js): it stays usable while another panel signs in, and
// the latest choice wins (main.ts opens only the latest switch). Kept free of the DOM so the tests
// run on Node alone.

/**
 * @param {(id: string) => Promise<boolean>} switchPanel
 */
export function panelSelection(switchPanel) {
  /** The environment chosen last, while its switch is under way. @type {string | null} */
  let pending = null;
  let turn = 0;
  return {
    /**
     * The environment the selector names: the one the main process says a switch is opening
     * (`published`, wherever that switch started: reload and the browser act on the same one),
     * else the one chosen here until its switch reaches the main process, else the one on screen.
     * @param {string | null} current
     * @param {string | null} [published]
     */
    shown: (current, published = null) => published ?? pending ?? current ?? "",
    /**
     * Switch to `id`. Choosing the panel on screen again while another one is still opening
     * switches back to it, so that choice wins too, also when that switch started elsewhere
     * (the panel's own switcher): `published` is the one the main process says is opening.
     * @param {string} id
     * @param {string | null} current
     * @param {string | null} [published]
     */
    async choose(id, current, published = null) {
      const opening = published ?? pending;
      if (!id || id === opening || (id === current && opening === null)) return false;
      const mine = ++turn;
      pending = id;
      try {
        return await switchPanel(id);
      } finally {
        if (mine === turn) pending = null;
      }
    },
  };
}
