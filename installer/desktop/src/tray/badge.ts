// The number on the tray icon where the system has none of its own: a red badge drawn on the
// icon's pixels, because the main process has no canvas. macOS writes it beside the icon instead.

/** Pixels as Electron's `toBitmap()` gives them: 4 bytes each, blue, green, red and premultiplied alpha. */
export interface Pixels { readonly width: number; readonly height: number; readonly data: Uint8Array }

const RED = [0x2f, 0x2f, 0xd3], WHITE = [0xff, 0xff, 0xff];
/** Three by five, each row three bits. */
const DIGITS = [0o75557, 0o26227, 0o71747, 0o71717, 0o55711, 0o74717, 0o74757, 0o71111, 0o75757, 0o75717];
/** The size of one of a digit's dots. Windows shrinks a 32 pixel icon, so there it is bigger. */
const dotFor = (height: number) => (height >= 28 ? 3 : 2);

/** The icon with its badge in the lower right corner, which the Fyso mark leaves empty; the same icon when there is nothing to count. */
export function withBadge(icon: Pixels, count: number, dot = dotFor(icon.height)): Pixels {
  if (count <= 0) return icon;
  const more = count > 9, high = 7 * dot, wide = more ? 9 * dot : high;
  const out = { width: Math.max(icon.width, wide), height: icon.height, data: new Uint8Array(Math.max(icon.width, wide) * icon.height * 4) };
  for (let y = 0; y < icon.height; y++) out.data.set(icon.data.subarray(y * icon.width * 4, (y + 1) * icon.width * 4), y * out.width * 4);

  const left = out.width - wide, top = out.height - high;
  for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) paint(out, left + x, top + y, RED, cover(x, y, wide, high));
  const white = (x: number, y: number, w: number, h: number) => { for (let i = 0; i < w; i++) for (let k = 0; k < h; k++) paint(out, left + x + i, top + y + k, WHITE, 1); };
  const digit = DIGITS[Math.min(count, 9)]!, from = more ? Math.round(1.5 * dot) : 2 * dot;
  for (let row = 0; row < 5; row++) for (let column = 0; column < 3; column++) {
    if ((digit >> ((4 - row) * 3 + (2 - column))) & 1) white(from + column * dot, (1 + row) * dot, dot, dot);
  }
  if (more) {
    const thin = dot - 1, long = 4 * thin + (thin % 2), at = from + Math.floor(3.5 * dot), middle = Math.floor((high - thin) / 2) + (dot === 2 ? 1 : 0);
    white(at, middle, long, thin);
    white(at + (long - thin) / 2, middle - (long - thin) / 2, thin, long);
  }
  return out;
}

/** The badge by itself, for the taskbar button on Windows. */
export function badgeAlone(count: number): Pixels {
  const side = count > 9 ? 36 : 28;
  return withBadge({ width: side, height: side, data: new Uint8Array(side * side * 4) }, count, 4);
}

/** How much of a pixel the rounded shape covers, from 0 to 1. */
function cover(x: number, y: number, wide: number, high: number): number {
  const radius = high / 2, centre = Math.min(Math.max(x + 0.5, radius), wide - radius);
  return Math.min(1, Math.max(0, radius + 0.5 - Math.hypot(x + 0.5 - centre, y + 0.5 - radius)));
}

function paint({ width, data }: Pixels, x: number, y: number, colour: readonly number[], alpha: number): void {
  const at = (y * width + x) * 4;
  for (let i = 0; i < 4; i++) data[at + i] = Math.round((colour[i] ?? 255) * alpha + data[at + i]! * (1 - alpha));
}
