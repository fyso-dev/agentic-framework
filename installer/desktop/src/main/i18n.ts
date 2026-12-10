// UI copy goes through i18next (AGENTS.md): Spanish by default, English when the system asks
// for it. The tray labels are built here; the window gets the same resources (preload texts()).
// The app's own name is never written in a text: {{app}} is the channel's product name (D114),
// "Fyso" for stable and "Fyso Canary" for canary, so one set of texts serves both apps.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import i18next, { type i18n } from "i18next";

export const LANGUAGES = ["es", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

/** FYSO_LANG wins when it names a supported language; then the system's first match; else es. */
export function pickLanguage(preferred: readonly string[], override: string | undefined): Language {
  const supported = (tag: string | undefined) => LANGUAGES.find((l) => tag?.toLowerCase().split(/[-_]/)[0] === l);
  return supported(override) ?? preferred.map(supported).find((l) => l !== undefined) ?? "es";
}

export function loadResources(localesDir: string): Record<Language, { translation: Record<string, string> }> {
  const load = (lng: Language) => ({ translation: JSON.parse(readFileSync(join(localesDir, `${lng}.json`), "utf8")) });
  return { es: load("es"), en: load("en") };
}

/** The values every text may use: today only {{app}}, the app's name (channel.ts productName). */
export function textDefaults(productName: string): { app: string } {
  return { app: productName };
}

export async function createI18n(lng: Language, resources: ReturnType<typeof loadResources>, productName = "Fyso"): Promise<i18n> {
  const instance = i18next.createInstance();
  await instance.init({ lng, fallbackLng: "es", resources, interpolation: { escapeValue: false, defaultVariables: textDefaults(productName) } });
  return instance;
}
