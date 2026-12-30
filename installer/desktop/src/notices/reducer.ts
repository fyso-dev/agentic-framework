// Which system notifications to show, replace and close, and the number on the app's icon: every
// rule in one pure function over what each environment's reading says. The poller feeds it
// (poller.ts) and the main process carries out its effects (../main/notifications.ts).
import type { Notice, Reading } from "./reading.ts";

/** Failed readings in a row after which an environment that still runs has nothing to say. */
export const FAILURES = 3;
/** More new ones than this at once are told in one summary. */
export const BURST = 5;
/** Readings in a row with news under one key, a different one each time, that are enough to tell it. */
export const RESTLESS = 4;
/** How many keys already told are remembered; the oldest are forgotten first. */
const MEMORY = 5000;
/** How many marks of each. */
const MARKS = 20;

/** One matter of one person: two environments of the same person share it, two people never do. */
type Key = string;
const keyOf = (person: string, notice: Notice): Key => `${person}\n${notice.key}`;

type Present = {
  readonly notice: Notice;
  /** The same mark came in the reading before. */
  readonly steady: boolean;
  /** Readings in a row with this key, whatever its mark, since it was last told. */
  readonly streak: number;
};
type EnvironmentNotices = { readonly person: string | null; readonly pending: number; readonly present: ReadonlyMap<Key, Present>; readonly failures: number };

export type Destination = { readonly environment: string; readonly thread: string | null };
/** A notification on screen. A summary covers several keys; any other covers its own. */
type Live = Destination & { readonly covers: readonly Key[] };

export type NoticesState = {
  /** The person's choice in the tray menu, and whether this desktop shows notifications at all. */
  readonly enabled: boolean;
  /** The running environments that have answered. */
  readonly environments: ReadonlyMap<string, EnvironmentNotices>;
  /** Whose first reading each environment already had while the app runs. */
  readonly greeted: ReadonlyMap<string, string>;
  /** The last marks told, or let pass, for each key: two environments of a person may say different ones. */
  readonly told: ReadonlyMap<Key, readonly string[]>;
  readonly live: ReadonlyMap<string, Live>;
};

export type NoticesEvent =
  /** `reading` null: the environment did not answer something the app understands. */
  | { readonly kind: "reading"; readonly environment: string; readonly reading: Reading | null }
  /** The environments that run now; any other has nothing to say. */
  | { readonly kind: "running"; readonly environments: ReadonlySet<string> }
  | { readonly kind: "enabled"; readonly enabled: boolean };

export type Content = { readonly kind: "notice"; readonly notice: Notice } | { readonly kind: "summary"; readonly count: number };
export type Effect =
  /** Takes the place of the notification with the same `id`, if there is one. */
  | { readonly kind: "show"; readonly id: string; readonly content: Content; readonly silent: boolean }
  | { readonly kind: "close"; readonly id: string };

export const initialNotices = (enabled: boolean): NoticesState => ({ enabled, environments: new Map(), greeted: new Map(), told: new Map(), live: new Map() });

/** The number on the icon: what waits for each person, once however many environments they have. */
export function badge(state: NoticesState): number {
  const people = new Map<string, number>();
  for (const { person, pending } of state.environments.values()) if (person !== null) people.set(person, Math.max(people.get(person) ?? 0, pending));
  return [...people.values()].reduce((sum, pending) => sum + pending, 0);
}

/** Where a click on a notification goes, or null once it is not there any more. */
export function destination(state: NoticesState, id: string): Destination | null {
  const live = state.live.get(id);
  return live ? { environment: live.environment, thread: live.thread } : null;
}

export function reduceNotices(state: NoticesState, event: NoticesEvent): { state: NoticesState; effects: Effect[] } {
  switch (event.kind) {
    case "enabled":
      return event.enabled
        ? { state: { ...state, enabled: true }, effects: [] }
        : { state: { ...state, enabled: false, live: new Map() }, effects: [...state.live.keys()].map((id) => ({ kind: "close", id })) };
    case "running":
      return settle({ ...state, environments: new Map([...state.environments].filter(([id]) => event.environments.has(id))) }, []);
    case "reading":
      return event.reading ? read(state, event.environment, event.reading) : failed(state, event.environment);
  }
}

/** What an environment said stands through a failure or two, so nothing blinks. */
function failed(state: NoticesState, environment: string): { state: NoticesState; effects: Effect[] } {
  const last = state.environments.get(environment);
  if (!last) return { state, effects: [] };
  const environments = new Map(state.environments);
  if (last.failures + 1 >= FAILURES) environments.delete(environment);
  else environments.set(environment, { ...last, failures: last.failures + 1 });
  return settle({ ...state, environments }, []);
}

function read(state: NoticesState, environment: string, { person, pending, notices }: Reading): { state: NoticesState; effects: Effect[] } {
  const before = state.environments.get(environment)?.present;
  const present = new Map<Key, Present>();
  for (const notice of person === null ? [] : notices) {
    const key = keyOf(person!, notice);
    const last = before?.get(key);
    present.set(key, { notice, steady: last?.notice.mark === notice.mark, streak: (last?.streak ?? 0) + 1 });
  }
  const first = person !== null && state.greeted.get(environment) !== person;
  // Told on the second reading in a row, so what an open page reads at once never shows.
  const news = [...present].filter(([key, p]) => !state.told.get(key)?.includes(p.notice.mark) && (first || p.steady || p.streak >= RESTLESS));

  const told = new Map(state.told);
  for (const [key, p] of news) {
    const marks = told.get(key) ?? [];
    told.delete(key);
    told.set(key, [...marks, p.notice.mark].slice(-MARKS));
    present.set(key, { ...p, streak: 0 });
  }
  for (const key of told.keys()) {
    if (told.size <= MEMORY) break;
    told.delete(key);
  }
  const next: NoticesState = {
    ...state,
    environments: new Map(state.environments).set(environment, { person, pending, present, failures: 0 }),
    greeted: first ? new Map(state.greeted).set(environment, person) : state.greeted,
    told,
  };
  // Switched off, they count as told: switching on again does not bring back what already passed.
  if (!state.enabled) return { state: next, effects: [] };

  const live = new Map(state.live);
  const effects: Effect[] = [];
  const show = (key: Key, { notice }: Present, silent: boolean) => {
    live.set(key, { environment, thread: notice.thread, covers: [key] });
    effects.push({ kind: "show", id: key, content: { kind: "notice", notice }, silent });
  };
  for (const [key, p] of news) if (state.live.has(key)) show(key, p, true);
  const added = news.filter(([key]) => !state.live.has(key));
  if (added.length > BURST || (first && added.length > 1)) {
    // No person's id is empty, so this never is another notification's.
    const id = `\n${environment}`;
    const before = live.get(id)?.covers ?? [];
    const covers = [...new Set([...before.filter((key) => present.has(key)), ...added.map(([key]) => key)])];
    live.set(id, { environment, thread: null, covers });
    effects.push({ kind: "show", id, content: { kind: "summary", count: covers.length }, silent: added.every(([key]) => before.includes(key)) });
  } else {
    for (const [key, p] of added) show(key, p, false);
  }
  return settle({ ...next, live }, effects);
}

/** Close what no environment says any more, and point the rest at one that still says it. */
function settle(state: NoticesState, effects: Effect[]): { state: NoticesState; effects: Effect[] } {
  const live = new Map<string, Live>();
  const closed: Effect[] = [];
  const says = (environment: string, key: Key) => state.environments.get(environment)?.present.has(key) === true;
  for (const [id, item] of state.live) {
    // A summary stops covering what got a notification of its own.
    const covers = item.covers.filter((key) => (key === id || !state.live.has(key)) && [...state.environments.keys()].some((e) => says(e, key)));
    if (covers.length === 0) {
      closed.push({ kind: "close", id });
      continue;
    }
    const environment = covers.some((key) => says(item.environment, key)) ? item.environment : [...state.environments.keys()].find((e) => says(e, covers[0]!))!;
    live.set(id, { ...item, environment, covers });
  }
  return { state: { ...state, live }, effects: [...closed, ...effects] };
}
