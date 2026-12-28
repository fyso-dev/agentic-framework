// The system's side of the notices: Electron notifications and the number on the app's icon. The
// rules are ../notices/reducer.ts; this file only carries out its effects.
import { app, Notification } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { NoticePoller, type NoticePlace } from "../notices/poller.ts";
import { readNotices } from "../notices/reading.ts";
import { badge, destination, initialNotices, reduceNotices, type Destination, type Effect, type NoticesEvent, type NoticesState } from "../notices/reducer.ts";
import { noticeText } from "../notices/text.ts";
import type { Translate } from "../tray/menu-model.ts";

export class Notifications {
  /** Notifications on screen. Kept here because one that is garbage collected loses its click. */
  readonly #shown = new Map<string, Notification>();
  readonly #options: { readonly file: string; readonly t: Translate; readonly freedesktop: boolean; readonly open: (to: Destination) => void; readonly counted: (number: number) => void };
  readonly #poller: NoticePoller;
  /** False where the desktop has no notifications: then there is nothing to switch on or off. */
  readonly supported = Notification.isSupported();
  #wanted: boolean;
  #state: NoticesState;
  #badge = 0;
  #failed = false;

  constructor(options: {
    /** Where the person's choice is kept: a file of its own, so no other preference is written with it. */
    file: string;
    t: Translate;
    /** How this desktop shows notifications (platform.ts). */
    freedesktop: boolean;
    places: () => readonly NoticePlace[];
    open: (to: Destination) => void;
    /** The number changed: the tray icon shows it too. */
    counted: (number: number) => void;
  }) {
    this.#options = options;
    this.#wanted = readChoice(options.file);
    this.#state = initialNotices(this.supported && this.#wanted);
    this.#poller = new NoticePoller({ places: options.places, read: (p) => readNotices(p.socket, p.distribution, p.folder), tell: (event) => this.#tell(event) });
  }

  /** The tray's checkbox, or null when it would do nothing. */
  get choice(): boolean | null {
    return this.supported ? this.#wanted : null;
  }

  choose(enabled: boolean): void {
    this.#wanted = enabled;
    this.#tell({ kind: "enabled", enabled: this.supported && enabled });
    try {
      writeFileSync(this.#options.file, JSON.stringify({ enabled }), { mode: 0o600 });
    } catch {
      console.warn("Could not persist the notifications preference");
    }
  }

  start(): void {
    this.#poller.start();
  }

  /** Nobody answers a click once the app is gone, so none stays behind. */
  stop(): void {
    this.#poller.stop();
    for (const id of [...this.#shown.keys()]) this.#close(id);
  }

  #tell(event: NoticesEvent): void {
    const { state, effects } = reduceNotices(this.#state, event);
    this.#state = state;
    for (const effect of effects) {
      if (effect.kind === "close") this.#close(effect.id);
      else this.#show(effect);
    }
    const number = badge(state);
    // Only on a change: on macOS the icon's number can ask for permission.
    if (number === this.#badge) return;
    this.#badge = number;
    // Windows has no such number.
    if (process.platform !== "win32") app.setBadgeCount(number);
    this.#options.counted(number);
  }

  #show({ id, content, silent }: Extract<Effect, { kind: "show" }>): void {
    this.#close(id);
    const at = destination(this.#state, id);
    const { t, freedesktop } = this.#options;
    const notification = new Notification({ ...noticeText(content, t, freedesktop), silent });
    notification.on("click", () => {
      // It may have moved to another environment since; read meanwhile, it still opens where it was.
      const to = destination(this.#state, id) ?? at;
      if (to) this.#options.open(to);
    });
    notification.on("failed", (_event, error) => {
      // An unsigned app on macOS fails every time: said once, and nothing is retried.
      if (!this.#failed) console.warn("notifications:", error);
      this.#failed = true;
    });
    this.#shown.set(id, notification);
    notification.show();
  }

  #close(id: string): void {
    this.#shown.get(id)?.close();
    this.#shown.delete(id);
  }
}

/** On unless the person switched them off; an unreadable file is no choice. */
function readChoice(file: string): boolean {
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as { enabled?: unknown } | null)?.enabled !== false;
  } catch {
    return true;
  }
}
