// The number on the tray icon where the system has none of its own: a red badge drawn on the
// icon's pixels, because the main process has no canvas. macOS writes it beside the icon instead.

/** Pixels as Electron's `toBitmap()` gives them: 4 bytes each, blue, green, red and premultiplied alpha. */
export interface Pixels { readonly width: number; readonly height: number; readonly data: Uint8Array }

const RED = [0x2f, 0x2f, 0xd3], WHITE = [0xff, 0xff, 0xff];
/** Three by five, each row three bits. */
const DIGITS = [0o75557, 0o26227, 0o71747, 0o71717, 0o55711, 0o74717, 0o74757, 0o71111, 0o75757, 0o75717];
/** From here down a digit is not readable: the badge is a plain dot. */
const SMALLEST_WITH_NUMBER = 20;

/** The icon with its badge in the lower right corner, which the Fyso mark leaves empty; the same icon when there is nothing to count. */
export function withBadge(icon: Pixels, count: number): Pixels {
  if (count <= 0) return icon;
  const number = icon.height >= SMALLEST_WITH_NUMBER, more = count > 9;
  const high = number ? 14 : 8, wide = number && more ? 18 : high;
  const out = { width: Math.max(icon.width, wide), height: icon.height, data: new Uint8Array(Math.max(icon.width, wide) * icon.height * 4) };
  for (let y = 0; y < icon.height; y++) out.data.set(icon.data.subarray(y * icon.width * 4, (y + 1) * icon.width * 4), y * out.width * 4);

  const left = out.width - wide, top = out.height - high;
  for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) paint(out, left + x, top + y, RED, cover(x, y, wide, high));
  if (!number) return out;
  const digit = DIGITS[Math.min(count, 9)]!, from = left + (more ? 3 : 4);
  for (let row = 0; row < 5; row++) for (let column = 0; column < 3; column++) {
    if (!((digit >> ((4 - row) * 3 + (2 - column))) & 1)) continue;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) paint(out, from + column * 2 + dx, top + 2 + row * 2 + dy, WHITE, 1);
  }
  if (more) for (let i = 0; i < 5; i++) { paint(out, from + 7 + i, top + 7, WHITE, 1); paint(out, from + 9, top + 5 + i, WHITE, 1); }
  return out;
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
