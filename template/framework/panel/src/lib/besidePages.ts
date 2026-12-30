import { useRef, useState } from "react";

type Choice = (key: string) => boolean | null;

/**
 * The page left open, else the first page on a wide screen unless the person closed it. `shown` is the one that opened
 * by itself before: it stays while the person has not closed it, even if a page that goes first appears.
 */
export function openBeside(keys: readonly string[], choice: Choice, wide: boolean, shown?: string): string | undefined {
  const chosen = keys.find((key) => choice(key) === true);
  if (chosen !== undefined) return chosen;
  if (shown !== undefined && keys.includes(shown) && choice(shown) === null) return shown;
  return wide && keys.length > 0 && choice(keys[0]) === null ? keys[0] : undefined;
}

/** What a click on one page's button decides: opening it closes the others. */
export function toggleBeside(keys: readonly string[], key: string, open: string | undefined): Record<string, boolean> {
  return open === key ? { [key]: false } : Object.fromEntries(keys.map((other) => [other, other === key]));
}

const storageKey = (key: string) => `fy-beside:${key}`;
function saved(key: string): boolean | null {
  try {
    const value = localStorage.getItem(storageKey(key));
    return value === "1" ? true : value === "0" ? false : null;
  } catch { return null; }
}

/** Which of these pages is open beside the conversation, remembered per page in this browser. */
export function useBeside(keys: readonly string[]) {
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  // Read once, so resizing never closes a page in use. Same breakpoint as .agent-split in styles.css.
  const [wide] = useState(() => window.matchMedia("(min-width: 1101px)").matches);
  const shown = useRef<string | undefined>(undefined);
  const open = openBeside(keys, (key) => choices[key] ?? saved(key), wide, shown.current);
  shown.current = open;
  const last = useRef<string | undefined>(undefined);
  if (open !== undefined) last.current = open;
  const toggle = (key: string) => {
    const next = toggleBeside(keys, key, open);
    setChoices((current) => ({ ...current, ...next }));
    try {
      for (const [page, value] of Object.entries(next)) localStorage.setItem(storageKey(page), value ? "1" : "0");
    } catch { /* the choice lasts this visit */ }
  };
  /** What the edge between the chat and the column shows or hides: the open page, else the last one that was. */
  const edge = open ?? (last.current !== undefined && keys.includes(last.current) ? last.current : keys[0]);
  return { open, edge, toggle };
}
