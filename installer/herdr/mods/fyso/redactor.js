/**
 * The shared Herdr secret filter (D113). Used directly by the native mod and
 * local Node helper, and packaged as source for the remote Node helper.
 *
 * `redactor(values)` masks:
 *  - each known secret value on the whole text, before any split into lines, in its plain,
 *    URL-encoded, base64 and JSON-escaped forms (once and twice escaped), and then each line of a
 *    multiline value on its own as a fallback (a PEM key re-indented or with other line endings);
 *  - Bearer/Basic credentials, Cookie and Set-Cookie headers, and secret-named keys: plain
 *    (`password=…`, `token: …`) or quoted JSON (`"password":"…"`, escaped `\"password\":\"…\"`).
 * `text(value)` filters a complete text; `stream()` returns `{ push(chunk), end() }` for a stream:
 * it emits each whole line as soon as it arrives and holds back only the lines where a multiline
 * value may have started, so a value split between chunks is still masked. `envSecrets(env)` are the values of secret-named variables.
 */
export function envSecrets(env) {
  return Object.entries(env || {})
    .filter(([key, value]) => /auth|key|token|pass|secret|credential/i.test(key) && typeof value === "string" && value)
    .map(([, value]) => value);
}
export function redactor(values) {
  const base64 = (value) => typeof Buffer !== "undefined" ? Buffer.from(value).toString("base64") : null;
  const escaped = (value) => JSON.stringify(value).slice(1, -1);
  const known = [...new Set((values || []).filter((value) => typeof value === "string" && value).flatMap((value) => [
    value, encodeURIComponent(value), base64(value), escaped(value), escaped(escaped(value)),
    ...value.split(/\r?\n|\r/).map((line) => line.trim()).filter((line) => line.length >= 4),
  ]).filter(Boolean))].sort((a, b) => b.length - a.length);
  const mask = (text) => known.reduce((out, secret) => out.split(secret).join("[redacted]"), text);
  const text = (value) => mask(mask(String(value)).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""))
    .replace(/\b(Bearer|Basic) [A-Za-z0-9+/=_.-]+/gi, "$1 [redacted]")
    .replace(/(^|[^\w"'\\-])((?:set-)?cookie)\s*:\s*(?![\s"'\\])[^\r\n]*/gim, "$1$2: [redacted]")
    .replace(/\b([\w-]*(?:password|passwd|token|secret|api[_-]?key|cookie))(\\?["'])?(\s*[:=]\s*)(?!\[redacted\])(?:(?=(\\?["']))(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\"(?:\\\\(?:\\[\s\S]|[^\\])|\\(?!")[\s\S]|[^\\])*\\"|\\'(?:\\\\(?:\\[\s\S]|[^\\])|\\(?!')[\s\S]|[^\\])*\\')|\[[^\]]*\]|[^\s,;}]+)/gi,
      (_, key, quote, sep, open) => quote || open ? key + (quote ?? "") + sep + (open ?? "") + "[redacted]" + (open ?? "") : key + "=[redacted]");
  // The end of the text that may be emitted now: after the last line break, but never inside a known
  // value or before text that may still grow into one. Only a value with a line break can cross a
  // line end, so the held back suffix starts at the line where such a (partial) multiline value starts.
  const multiline = known.filter((secret) => secret.includes("\n"));
  const cutAt = (buffer) => {
    let cut = buffer.lastIndexOf("\n") + 1;
    for (let moved = true; moved && cut > 0;) {
      moved = false;
      for (const secret of multiline) {
        for (let at = buffer.indexOf(secret[0], Math.max(0, cut - secret.length + 1)); at !== -1 && at < cut; at = buffer.indexOf(secret[0], at + 1)) {
          if (secret.startsWith(buffer.slice(at, at + secret.length))) { cut = at === 0 ? 0 : buffer.lastIndexOf("\n", at - 1) + 1; moved = true; break; }
        }
        if (moved) break;
      }
    }
    return cut;
  };
  const stream = () => {
    let buffer = "";
    return {
      push(chunk) {
        buffer += String(chunk);
        const cut = cutAt(buffer);
        const head = buffer.slice(0, cut);
        buffer = buffer.slice(cut);
        return head ? text(head) : "";
      },
      end() {
        const rest = buffer;
        buffer = "";
        return rest ? text(rest) : "";
      },
    };
  };
  return { text, stream };
}
