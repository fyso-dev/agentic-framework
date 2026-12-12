// @ts-check
/** @typedef {import("../shared/api.ts").CreateView} CreateView */

// The UI follows the installer's actual checkpoints. Never infer resumability from a stage.
export const steps = /** @type {const} */ (["cli", "origin", "details", "install", "verify"]);

/**
 * @param {CreateView | null} view
 * @param {boolean} choseEngine
 * @param {boolean} hasDestination
 */
export function currentStep(view, choseEngine, hasDestination) {
  if (!view || view.kind === "form") return !choseEngine ? "cli" : hasDestination ? "details" : "origin";
  if (view.kind === "done") return "verify";
  if (view.kind === "running") return view.stage === "checking" || view.stage === "connecting" ? "verify" : "install";
  return view.phase === "doctor" || view.phase === "registered" || view.phase === "extension" ? "verify" : "install";
}

/**
 * Start once per visible install. A stage update must not interrupt someone reading.
 * @param {HTMLElement} root
 * @param {import("i18next").TFunction} t
 */
export function installGuide(root, t) {
  const cards = [...root.querySelectorAll("article")];
  const toggle = /** @type {HTMLButtonElement} */ (root.querySelector("#guide-toggle"));
  const position = /** @type {HTMLElement} */ (root.querySelector("#guide-position"));
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let current = 0;
  let visible = false;
  let playing = false;
  /** @type {number | undefined} */
  let timer;

  function translateGuide() {
    for (const [id, , label] of controls) root.querySelector("#" + id)?.setAttribute("aria-label", t(label));
    position.textContent = t("wizard.position", { current: current + 1, total: cards.length });
    toggle.textContent = t(playing ? "wizard.pause" : "wizard.play");
  }

  function paint() {
    window.clearTimeout(timer);
    cards.forEach((card, index) => { card.hidden = index !== current; });
    translateGuide();
    if (visible && playing && !document.hidden) {
      timer = window.setTimeout(() => {
        current = (current + 1) % cards.length;
        paint();
      }, 12000);
    }
  }

  const controls = /** @type {const} */ ([["guide-previous", -1, "wizard.previous"], ["guide-next", 1, "wizard.next_agent"]]);
  for (const [id, delta] of controls) {
    const button = /** @type {HTMLButtonElement} */ (root.querySelector(`#${id}`));
    button.addEventListener("click", () => {
      playing = false;
      current = (current + delta + cards.length) % cards.length;
      paint();
    });
  }
  toggle.addEventListener("click", () => { playing = !playing; paint(); });
  motion.addEventListener("change", () => { if (motion.matches) { playing = false; paint(); } });
  document.addEventListener("visibilitychange", paint);
  const showGuide = (/** @type {boolean} */ running) => {
    if (visible === running) return;
    visible = running;
    current = 0;
    playing = running && !motion.matches;
    paint();
  };
  return { showGuide, translateGuide };
}
