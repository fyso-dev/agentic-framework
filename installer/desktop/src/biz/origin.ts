// Which Fyso Business the app signs in to. Production is https://fyso.biz; FYSO_BIZ_URL, the
// same override as the Swift app and fyso-ext-biz, points at another one for development.
// The rule is fyso-ext-biz's own `biz_url` validator (copier.yml): HTTPS, or HTTP only on
// localhost or 127.0.0.1, an origin with no path. An origin the extension would refuse is
// refused here, before the person signs in.

export const PRODUCTION_BIZ = "https://fyso.biz";

declare const brand: unique symbol;
/** `scheme://host[:port]`, byte-equal to what the extension compares in its grant file. */
export type BizUrl = string & { readonly [brand]: "BizUrl" };

const ALLOWED = /^(https:\/\/[a-zA-Z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1))(:[0-9]+)?$/;

export function parseBizUrl(value: string): BizUrl | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) return null;
  return ALLOWED.test(url.origin) ? (url.origin as BizUrl) : null;
}

export type BizTarget = { readonly url: BizUrl; readonly dev: boolean } | { readonly invalid: string };

export function bizTarget(env: NodeJS.ProcessEnv): BizTarget {
  const raw = env.FYSO_BIZ_URL?.trim();
  if (!raw) return { url: PRODUCTION_BIZ as BizUrl, dev: false };
  const url = parseBizUrl(raw);
  return url ? { url, dev: url !== PRODUCTION_BIZ } : { invalid: raw };
}
