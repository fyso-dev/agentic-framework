// The words of a notification: who, what kind of thing and its title. Never what a message says; the
// extension does not send it (reading.ts).
import type { Translate } from "../tray/menu-model.ts";
import type { Content } from "./reducer.ts";

/** The kinds with words of their own; any other reads as `notice.other`. */
export const KNOWN_TYPES = ["consulta", "posta", "pedido", "sumada", "resultado", "respuesta", "sala", "revisar"] as const;
const known = (type: string): type is (typeof KNOWN_TYPES)[number] => (KNOWN_TYPES as readonly string[]).includes(type);

/** `markup`: this desktop reads the body as markup (Linux), so nothing in it may look like a tag. */
export function noticeText(content: Content, t: Translate, markup: boolean): { title: string; body: string } {
  if (content.kind === "summary") return { title: t("notice.summary", { count: content.count }), body: t("notice.summary_body") };
  const { type, person, title, count } = content.notice;
  const who = person ?? t(type === "revisar" ? "notice.your_bot" : "notice.someone");
  return {
    title: t(known(type) ? `notice.${type}` : "notice.other", { who, count }),
    body: markup ? title.replaceAll("<", "‹").replaceAll(">", "›") : title,
  };
}

/** The page a notification opens, as the extension reads it from the panel's address. */
export const noticeHash = (thread: string | null) => `#/extensions/biz/colaboracion${thread ? `?hilo=${thread}` : ""}`;
