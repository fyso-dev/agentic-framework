// A copied panel password leaves the clipboard after a while, but only if it is still what the
// clipboard holds: something the person copied afterwards stays.

export const CLEAR_AFTER_MS = 30_000;

/** Electron's main-process clipboard (its readText is asynchronous since Electron 45). */
export type ClipboardAccess = { readonly readText: () => Promise<string>; readonly clear: () => void };
export type Timers = {
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
};

const NODE_TIMERS: Timers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer as NodeJS.Timeout),
};

export class ClipboardClear {
  readonly #clipboard: ClipboardAccess;
  readonly #ms: number;
  readonly #timers: Timers;
  #pending: { readonly text: string; readonly timer: unknown } | null = null;

  constructor(clipboard: ClipboardAccess, { ms = CLEAR_AFTER_MS, timers = NODE_TIMERS }: { ms?: number; timers?: Timers } = {}) {
    this.#clipboard = clipboard;
    this.#ms = ms;
    this.#timers = timers;
  }

  /** `text` was just copied: clear it after the delay. A later copy restarts the count. */
  copied(text: string): void {
    if (this.#pending) this.#timers.clearTimeout(this.#pending.timer);
    this.#pending = { text, timer: this.#timers.setTimeout(() => void this.flush(), this.#ms) };
  }

  get pending(): boolean {
    return this.#pending !== null;
  }

  /** Clear now if the clipboard still holds the copied text (also when the app quits). */
  async flush(): Promise<void> {
    if (!this.#pending) return;
    this.#timers.clearTimeout(this.#pending.timer);
    const { text } = this.#pending;
    this.#pending = null;
    if ((await this.#clipboard.readText().catch(() => "")) === text) this.#clipboard.clear();
  }
}
