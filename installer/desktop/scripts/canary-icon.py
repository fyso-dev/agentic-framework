#!/usr/bin/env python3
"""Draw the canary app's icon (D114): build/icon.png with an amber "CANARY" band across its
top-left corner, written to build/icon-canary.png. Standard library only, deterministic: the
committed file is this script's output. electron-builder makes the .icns and .ico from it, as
it does from build/icon.png for stable.

    python3 scripts/canary-icon.py [source.png] [output.png]
"""
import math
import struct
import sys
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
AMBER = (245, 158, 11)
INK = (41, 24, 0)
# Band between these values of x + y, in pixels of a 512 icon (scaled for other sizes).
BAND = (150, 272)
FONT = {
    "C": [".###.", "#...#", "#....", "#....", "#....", "#...#", ".###."],
    "A": [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    "N": ["#...#", "##..#", "#.#.#", "#.#.#", "#..##", "#...#", "#...#"],
    "R": ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
    "Y": ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
}
TEXT = "CANARY"
SAMPLES = 4


def read_png(path):
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "not a PNG"
    pos, idat, header = 8, b"", None
    while pos < len(data):
        length, kind = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + length]
        if kind == b"IHDR":
            header = struct.unpack(">IIBBBBB", body)
        elif kind == b"IDAT":
            idat += body
        pos += 12 + length
    width, height, depth, color, _, _, interlace = header
    assert (depth, color, interlace) == (8, 6, 0), "expected 8-bit RGBA, not interlaced"
    raw, stride, bpp = zlib.decompress(idat), width * 4, 4
    rows, prev, i = [], bytearray(stride), 0
    for _ in range(height):
        kind, line = raw[i], bytearray(raw[i + 1:i + 1 + stride])
        i += 1 + stride
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b = prev[x]
            c = prev[x - bpp] if x >= bpp else 0
            if kind == 1:
                line[x] = (line[x] + a) & 255
            elif kind == 2:
                line[x] = (line[x] + b) & 255
            elif kind == 3:
                line[x] = (line[x] + (a + b) // 2) & 255
            elif kind == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(line)
        prev = line
    return width, height, rows


def write_png(path, width, height, rows):
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    raw = b"".join(b"\x00" + bytes(row) for row in rows)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
                     + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def paint(x, y, scale):
    """What covers point (x, y): None, AMBER or INK."""
    lo, hi = BAND[0] * scale, BAND[1] * scale
    if not lo <= x + y <= hi:
        return None
    # Text runs along the band (up and to the right), centred on the diagonal x = y.
    along = (x - y) / math.sqrt(2)
    across = (x + y - (lo + hi) / 2) / math.sqrt(2)
    cell = (hi - lo) / math.sqrt(2) / 12
    columns = len(TEXT) * 6 - 1
    col = math.floor(along / cell + columns / 2)
    row = math.floor(across / cell + 3.5)
    if 0 <= col < columns and 0 <= row < 7 and col % 6 != 5:
        if FONT[TEXT[col // 6]][row][col % 6] == "#":
            return INK
    return AMBER


def main():
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "build" / "icon.png"
    output = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE / "build" / "icon-canary.png"
    width, height, rows = read_png(source)
    scale = width / 512
    for y in range(height):
        row = rows[y]
        if (y - 1) > BAND[1] * scale:
            break
        for x in range(width):
            if x + y > BAND[1] * scale + 2:
                break
            if x + y < BAND[0] * scale - 2:
                continue
            totals, hits = [0, 0, 0], 0
            for sy in range(SAMPLES):
                for sx in range(SAMPLES):
                    color = paint(x + (sx + 0.5) / SAMPLES, y + (sy + 0.5) / SAMPLES, scale)
                    if color:
                        hits += 1
                        totals = [t + c for t, c in zip(totals, color)]
            if not hits:
                continue
            cover = hits / SAMPLES ** 2
            r, g, b, a = row[x * 4:x * 4 + 4]
            mark = [t / hits for t in totals]
            # The band over whatever is under it ("over" compositing, straight alpha).
            alpha = cover + a / 255 * (1 - cover)
            mixed = [(m * cover + c * a / 255 * (1 - cover)) / alpha for m, c in zip(mark, (r, g, b))]
            row[x * 4:x * 4 + 4] = bytes([round(v) for v in mixed] + [round(alpha * 255)])
    write_png(output, width, height, rows)
    print(f"wrote {output.relative_to(HERE) if output.is_relative_to(HERE) else output}")


if __name__ == "__main__":
    main()
