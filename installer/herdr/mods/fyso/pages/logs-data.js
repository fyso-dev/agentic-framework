// Pure logic of the Registros screen: process-compose log lines in, filtered rows out.
// No Herdr imports, so `node --test` can load it (tests/herdr-pages-logs.test.cjs).

export const KEEP = 2000;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function levelOf(word) {
  const w = String(word ?? "").toLowerCase();
  if (["error", "err", "fatal", "panic", "critical", "crit", "severe"].includes(w)) return "error";
  if (["warn", "warning"].includes(w)) return "warn";
  return "info";
}

const pad = (n) => String(n).padStart(2, "0");
const clock = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** One line of process-compose's log: logfmt (`time=… level=… msg=…`), JSON, or plain text. */
export function parseLine(raw, source = "") {
  const line = String(raw ?? "").replace(ANSI, "").replace(/\r/g, "");
  let ts = null, level = null, msg = line;
  const trimmed = line.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const j = JSON.parse(trimmed);
      if (j && typeof j === "object") {
        const when = j.ts ?? j.time ?? j.timestamp;
        ts = typeof when === "number" ? Math.round(when * (when < 1e11 ? 1000 : 1)) : Date.parse(when ?? "");
        level = typeof j.level === "string" ? levelOf(j.level) : null;
        const text = j.msg ?? j.message;
        if (typeof text === "string") {
          const extra = Object.keys(j).filter((k) => !["ts", "time", "timestamp", "level", "msg", "message", "logger"].includes(k))
            .slice(0, 4).map((k) => `${k}=${typeof j[k] === "object" ? JSON.stringify(j[k]) : j[k]}`);
          msg = [text, ...extra].join(" ");
        }
      }
    } catch { /* plain text below */ }
  } else {
    const t = /(?:^|\s)time="?([^"\s]+)"?/.exec(line);
    const l = /(?:^|\s)level=("?)([A-Za-z]+)\1/.exec(line);
    const m = /(?:^|\s)msg=(?:"((?:[^"\\]|\\.)*)"|(\S+))/.exec(line);
    if (t && l) {
      ts = Date.parse(t[1]);
      level = levelOf(l[2]);
      if (m) {
        const message = (m[1] ?? m[2]).replace(/\\"/g, '"');
        const rest = line.slice(m.index + m[0].length).trim();
        msg = rest ? `${message} ${rest}` : message;
      }
    } else {
      const iso = /^\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\]?\s*/.exec(line);
      if (iso) { ts = Date.parse(iso[1].replace(",", ".").replace(" ", "T")); msg = line.slice(iso[0].length); }
    }
  }
  if (level === null) {
    if (/\b(ERROR|FATAL|PANIC|ERR|ERRO)\b|\[(error|fatal|panic)\]/.test(msg)) level = "error";
    else if (/\b(WARN|WARNING|WRN)\b|\[warn(ing)?\]/.test(msg)) level = "warn";
    else level = "info";
  }
  return { ts: Number.isFinite(ts) ? ts : null, time: Number.isFinite(ts) ? clock(ts) : "", level, msg: msg.trim(), source };
}

/** Lines of every source, oldest first (a line without a time follows the one before it); the last KEEP. */
export function merge(bySource, keep = KEEP) {
  const all = [];
  let order = 0;
  for (const [source, lines] of Object.entries(bySource)) {
    let last = 0;
    for (const raw of lines) {
      const row = typeof raw === "string" ? parseLine(raw, source) : raw;
      if (row.ts !== null) last = row.ts;
      all.push({ ...row, key: last, order: order += 1 });
    }
  }
  all.sort((a, b) => a.key - b.key || a.order - b.order);
  return all.slice(-keep);
}

/** Warnings and errors of each source. */
export function counts(bySource) {
  const out = {};
  for (const [source, lines] of Object.entries(bySource)) {
    let warn = 0, error = 0;
    for (const raw of lines) {
      const { level } = typeof raw === "string" ? parseLine(raw, source) : raw;
      if (level === "warn") warn += 1;
      else if (level === "error") error += 1;
    }
    out[source] = { warn, error };
  }
  return out;
}

/** Source, level and text filters; `query` words all have to appear (case-insensitive). */
export function filterLines(lines, { source = "all", level = "all", query = "" } = {}) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  return lines.filter((line) => {
    if (source !== "all" && line.source !== source) return false;
    if (level !== "all" && line.level !== level) return false;
    if (!words.length) return true;
    const hay = `${line.source} ${line.msg}`.toLowerCase();
    return words.every((word) => hay.includes(word));
  });
}

/** The text copied: one line each, `HH:MM:SS source LEVEL message`. */
export function asText(lines) {
  return lines.map((line) => `${[line.time, line.source, line.level.toUpperCase()].filter(Boolean).join(" ")} ${line.msg}`).join("\n");
}

/** Process names safe for the service call. */
export function validSource(name) {
  return typeof name === "string" && /^[\w.@-]+$/.test(name);
}
