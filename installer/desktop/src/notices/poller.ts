// Asks every live Fyso Business environment what waits for its person, one question at a time
// each. It keeps nothing but when it asked: what the answers mean is the reducer's.
import type { Reading } from "./reading.ts";
import type { NoticesEvent } from "./reducer.ts";

export type NoticePlace = { readonly id: string; readonly socket: string; readonly distribution?: string | undefined; readonly folder: string };

export const EVERY_MS = 5000;
/** Each question to a WSL distribution starts a wsl.exe, so those are asked less often. */
export const WSL_EVERY_MS = 30_000;

export class NoticePoller {
  readonly #places: () => readonly NoticePlace[];
  readonly #read: (place: NoticePlace) => Promise<Reading | null>;
  readonly #tell: (event: NoticesEvent) => void;
  readonly #now: () => number;
  readonly #asked = new Map<string, number>();
  readonly #asking = new Set<string>();
  #timer: NodeJS.Timeout | null = null;
  #stopped = false;

  constructor(options: {
    places: () => readonly NoticePlace[];
    read: (place: NoticePlace) => Promise<Reading | null>;
    tell: (event: NoticesEvent) => void;
    now?: () => number;
  }) {
    this.#places = options.places;
    this.#read = options.read;
    this.#tell = options.tell;
    this.#now = options.now ?? (() => performance.now());
  }

  /** One round; the answers arrive on their own, and a slow environment holds back no other. */
  tick(): Promise<void[]> {
    const places = this.#places();
    const running = new Set(places.map((p) => p.id));
    for (const id of this.#asked.keys()) if (!running.has(id)) this.#asked.delete(id);
    this.#tell({ kind: "running", environments: running });
    const now = this.#now();
    // Half a round of slack: a timer that fires a moment early must not skip a whole round.
    const due = places.filter((p) => !this.#asking.has(p.id) && now - (this.#asked.get(p.id) ?? -Infinity) >= (p.distribution ? WSL_EVERY_MS : EVERY_MS) - EVERY_MS / 2);
    return Promise.all(due.map((place) => this.#ask(place, now)));
  }

  async #ask(place: NoticePlace, now: number): Promise<void> {
    this.#asking.add(place.id);
    this.#asked.set(place.id, now);
    const reading = await this.#read(place).catch(() => null);
    this.#asking.delete(place.id);
    // The app or the environment stopped while it was answering: what it said then no longer counts.
    if (!this.#stopped && this.#places().some((p) => p.id === place.id)) this.#tell({ kind: "reading", environment: place.id, reading });
  }

  start(): void {
    if (this.#timer) return;
    this.#stopped = false;
    this.#timer = setInterval(() => void this.tick(), EVERY_MS);
    void this.tick();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
