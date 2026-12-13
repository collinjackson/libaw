"""Draws libaw's Black Hole megabase (web/assets/megabase.svg): our own pixel art, CC0 like the
rest of libaw's art. A fortress three tiles wide and four tall, standing a little over its top row.
Run: python3 web/assets/make_megabase.py"""
from pathlib import Path

W, H, PX, HEAD = 30, 46, 4, 6           # pixels; board units a pixel; pixel rows above the top tile
C = {'o': '#16111c', 'd': '#2f2a3a', 's': '#4d4659', 'l': '#776f86', 'h': '#a39bb3',
     'p': '#55307a', 'q': '#8350b0', 'r': '#ff3d3d', 'y': '#ffcc33', 'g': '#9fe3ff', 'k': '#0b0910'}
g = [[None] * W for _ in range(H)]

def rect(x0, y0, x1, y1, c):            # inclusive
    for y in range(max(0, y0), min(H, y1 + 1)):
        for x in range(max(0, x0), min(W, x1 + 1)):
            g[y][x] = c

def box(x0, y0, x1, y1, fill, edge='o', light=None, shade=None):
    rect(x0, y0, x1, y1, edge)
    rect(x0 + 1, y0 + 1, x1 - 1, y1 - 1, fill)
    if light: rect(x0 + 1, y0 + 1, x1 - 1, y0 + 1, light); rect(x0 + 1, y0 + 1, x0 + 1, y1 - 1, light)
    if shade: rect(x0 + 1, y1 - 1, x1 - 1, y1 - 1, shade); rect(x1 - 1, y0 + 1, x1 - 1, y1 - 1, shade)

# The keep: a wide block over all twelve tiles, battlements along its top.
box(1, 12, 28, 45, 's', light='l', shade='d')
rect(8, 6, 21, 11, 'k')   # the inner wall behind the battlements (covers the top row's ground)
for x in range(2, 28, 4):
    box(x, 9, x + 2, 12, 's', light='l', shade='d')
# Side towers with purple armor plates and red beacons.
for x0 in (0, 22):
    box(x0, 4, x0 + 7, 34, 'd', light='s', shade='k')
    for y in (8, 16, 24):
        box(x0 + 2, y, x0 + 5, y + 5, 'p', light='q', shade='o')
    rect(x0 + 3, 2, x0 + 4, 3, 'o'); rect(x0 + 3, 1, x0 + 4, 1, 'r'); rect(x0 + 2, 4, x0 + 5, 4, 'o')
# The central spire with a dish and an antenna.
box(11, 3, 18, 22, 'l', light='h', shade='s')
rect(13, 6, 16, 8, 'g'); rect(13, 6, 16, 6, 'h')            # its window
box(10, 0, 19, 3, 'd', light='s', shade='k')                # the dish's rim
rect(14, -1, 15, 0, 'r')
# Black Hole's emblem on the keep: a dark disc ringed in purple, three teeth on top.
box(11, 24, 18, 31, 'k', edge='q')
for x in (11, 14, 17):
    rect(x, 22, x + 1, 23, 'q')
rect(13, 27, 16, 28, 'p')
# Hazard stripes along the base, over the doors.
for x in range(1, 29):
    rect(x, 35, x, 36, 'y' if (x // 2) % 2 == 0 else 'o')
# Three doors, one in each bottom tile (each a production point): heavy shutters in a lit frame.
for x0 in (1, 11, 21):
    box(x0, 37, x0 + 7, 45, 'o', edge='o')
    box(x0 + 1, 38, x0 + 6, 45, 'k', edge='d')
    for y in range(39, 45, 2):
        rect(x0 + 2, y, x0 + 5, y, 's')
    rect(x0 + 2, 38, x0 + 5, 38, 'r')

out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 {-HEAD * PX} {W * PX} {H * PX}" width="{W * PX}" height="{H * PX}" shape-rendering="crispEdges">',
       '<!-- libaw megabase: original pixel art, CC0 (web/assets/make_megabase.py) -->']
for y in range(H):
    x = 0
    while x < W:
        c = g[y][x]
        if c is None: x += 1; continue
        x1 = x
        while x1 + 1 < W and g[y][x1 + 1] == c: x1 += 1
        out.append(f'<rect x="{x * PX}" y="{(y - HEAD) * PX}" width="{(x1 - x + 1) * PX}" height="{PX}" fill="{C[c]}"/>')
        x = x1 + 1
out.append('</svg>')
Path(__file__).with_name('megabase.svg').write_text('\n'.join(out) + '\n')
