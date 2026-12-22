"""The abandoned towns: a hotel with one locked room, its key, the people inside, and what they bring to the truck."""
from kit import *
import sys, json
import world as W
from world import House, done, WD, WD2, WD3, PAINT, ROOF, BRICK, PLAS, STEEL, BLK, RUST, CONC, Z
OUT = W.OUT
WALL, CARPET, TRIM = srgb("8a7f68"), srgb("4a2220"), srgb("3a2a20")

class Hotel(House):
    """same walls as every house, but plastered inside: big panels keep the many rooms light"""
    def wall(self, a, b, z0, h, openings=(), t=.3, outside=1, inner=False, ec=PAINT, ic=WALL):
        if not inner:
            e0 = len(self.e.f); i0 = len(self.i.f)
        a2, b2 = Vector((*a, 0)), Vector((*b, 0)); L = (b2 - a2).length; d = (b2 - a2) / L; n = Vector((-d.y, d.x, 0)) * outside; ang = math.atan2(d.y, d.x); r = self.r
        xs = sorted({0, L, *[o[0] for o in openings], *[o[0] + o[1] for o in openings]})
        for x0, x1 in zip(xs, xs[1:]):
            m = (x0 + x1) / 2; op = next((o for o in openings if o[0] <= m <= o[0] + o[1]), None)
            for lo, hi in ([(z0, z0 + h)] if not op else [(z0, z0 + op[2]), (z0 + op[3], z0 + h)]):
                if hi - lo < .05: continue
                c = a2 + d * m; self.e.collider((c.x, c.y, (lo + hi) / 2), (x1 - x0, t, hi - lo), (0, 0, ang))
                for side, B, col in ((1, self.i if inner else self.e, ic if inner else ec), (-1, self.i, ic)):
                    k = side > 0 and not inner; step = 1.05 if k else 3.0; z = lo
                    while z < hi - .02:
                        w = min(step, hi - z); q = c + n * side * t * .42
                        if not (k and r.random() < .02): B.box((q.x, q.y, z + w / 2), (x1 - x0 - (.01 if k else 0), t * .2, w - (.03 if k else 0)), col, rot=(r.uniform(-.015, .015) if k else 0, 0, ang), jitter=.008 if k else 0)
                        z += w
                if lo == z0 and (hi - lo) > 1:      # dark panelling along the bottom
                    for side in ((1, -1) if inner else (-1,)): q = c + n * side * (t * .5 + .04); self.i.box((q.x, q.y, lo + 1.3), (x1 - x0, .07, 2.5), TRIM, rot=(0, 0, ang), jitter=.01)
        if not inner and z0 < 1.2: self.foot.append((a2, b2, n, z0, openings))
        for o in openings:
            for x in (o[0], o[0] + o[1]): c = a2 + d * x; (self.i if inner else self.e).box((c.x, c.y, z0 + (o[2] + o[3]) / 2), (.22, t * 1.5, o[3] - o[2] + .2), WD3, rot=(0, 0, ang))
            c = a2 + d * (o[0] + o[1] / 2); (self.i if inner else self.e).box((c.x, c.y, z0 + o[3] + .08), (o[1] + .3, t * 1.6, .22), WD3, rot=(0, 0, ang))
            if o[2] > .5:
                self.e.box((c.x, c.y, z0 + o[2]), (o[1] + .3, t * 1.8, .16), WD3, rot=(0, 0, ang)); q = c + n * t * .1; self.e.box((q.x, q.y, z0 + (o[2] + o[3]) / 2), (.12, .12, o[3] - o[2]), WD3, rot=(0, 0, ang))
                for k in range(r.choice((0, 1, 2, 2))):
                    zz = z0 + o[2] + (o[3] - o[2]) * (k + .6) / 3.2; q = c + n * t * .7; self.e.box((q.x, q.y, zz), (o[1] + .7, .1, .5), WD, rot=(0, r.uniform(-.25, .25), ang), jitter=.03)
                self.e.collider((c.x, c.y, z0 + (o[2] + o[3]) / 2), (o[1], t, o[3] - o[2]), (0, 0, ang))

# rooms behind the corridor: number -> (x centre, back or front row)
def hotel():
    h = Hotel("hotel", 61); X, Y, H = 27, 13, 9.2; EC = srgb("6f5a4c"); r = h.r; B = h.e; I = h.i
    B.box((0, 0, .3), (2 * X + .3, 2 * Y + .3, .6), CONC, jitter=.02)
    # carpet over boards: large strips
    for k in range(18): I.box((-X + 1.5 + k * 3, 0, Z - .08), (2.96, 2 * Y, .16), mix(CARPET, WD3, r.uniform(0, .35)), jitter=.01)
    B.collider((0, 0, Z - .3), (2 * X, 2 * Y, .6))
    win = lambda x: (x + X - 1.7, 3.4, 2.7, 6.9)
    rooms_x = (-22.25, -12.75, 12.75, 22.25)
    for f in (0, 1):
        z = Z + f * (H + .6); fr = [win(x) for x in rooms_x] + ([(X - 3, 6, 0, 8)] if f == 0 else [(X - 1.8, 3.6, 2.7, 6.9)])
        h.wall((-X, -Y), (X, -Y), z, H, sorted(fr), outside=-1, ec=EC); h.wall((-X, Y), (X, Y), z, H, [win(x) for x in rooms_x], outside=1, ec=EC)
        h.wall((-X, -Y), (-X, Y), z, H, [(11.4, 3.2, 3, 6.8)], outside=1, ec=EC); h.wall((X, -Y), (X, Y), z, H, [(11.4, 3.2, 3, 6.8)], outside=-1, ec=EC)
        B.box((0, 0, z + H + .3), (2 * X + .5, 2 * Y + .5, .55), srgb("4c4038"), jitter=.02)
        if f == 0: B.collider((0, 0, z + H + .3), (2 * X, 2 * Y, .6)); I.box((0, 0, z + H - .02), (2 * X, 2 * Y, .1), srgb("6c675a"))
    # corridor y -2.6 .. 2.6, four rooms on each side, a lobby in the middle
    D = 4.0
    for s in (-1, 1):
        x0, x1 = (-X, -8) if s < 0 else (8, X); cx = [x for x in rooms_x if x * s > 0]
        for yy, o in ((-2.6, 1), (2.6, -1)): h.wall((x0, yy), (x1, yy), Z, H, [(x - x0 - D / 2, D, 0, 7.6) for x in cx], outside=o, inner=True)
        for ya, yb in ((-Y, -2.6), (2.6, Y)):
            h.wall((s * 17.5, ya), (s * 17.5, yb), Z, H, (), outside=1, inner=True); h.wall((s * 8, ya), (s * 8, yb), Z, H, (), outside=1, inner=True)
    n = 0; nums = {}
    for y, xs in ((-1, rooms_x), (1, rooms_x)):
        for x in xs:
            n += 1; nums[n] = (x, y); c = (x, y * 2.6)
            q = (x + 2.7, y * 2.6 - y * .28); I.box((*q, Z + 5.4), (.95, .06, .7), srgb("a08a48"), bevel=0)      # number plate
            SEG7 = {1: "bc", 2: "abged", 3: "abgcd", 4: "fgbc", 5: "afgcd", 6: "afgedc", 7: "abc", 8: "abcdefg"}[n]; e = {"a": (0, .22, .26, .05), "g": (0, 0, .26, .05), "d": (0, -.22, .26, .05), "f": (-.13, .11, .05, .24), "b": (.13, .11, .05, .24), "e": (-.13, -.11, .05, .24), "c": (.13, -.11, .05, .24)}
            for g in SEG7: u, v, w2, h2 = e[g]; I.box((q[0] - y * -u, q[1] - y * .045, Z + 5.4 + v), (w2, .03, h2), BLK)
    # furniture: beds along the outer wall, a table, a chest of drawers. Room 6 (back row) is always the locked one
    for k, (x, y) in nums.items():
        h.bed(x - 1.6 + r.uniform(-.2, .2), y * 9.2, Z, 0 if y > 0 else math.pi); 
        if k != 6: h.table(x + 3.2, y * 6.2, Z, 0, 1.8, 2.6)
        I.box((x - 3.7, y * 4.6, Z + 1.5), (1.5, 2.6, 3), WD2, jitter=.03); [I.box((x - 2.93, y * 4.6, Z + .7 + j * .9), (.06, 2.2, .7), WD3) for j in range(3)]; B.collider((x - 3.7, y * 4.6, Z + 1.5), (1.5, 2.6, 3))
        if k != 6:      # doors left standing open
            a = y * r.uniform(1.0, 1.4); hx = x - D / 2 + .1; I.box((hx + math.cos(a) * 1.85, y * 2.75 + math.sin(a) * 1.85, Z + 3.7), (3.7, .18, 7.3), srgb("5a3a28"), rot=(0, 0, a), jitter=.01)
    # lobby: desk with pigeonholes, a couch, a chandelier on the floor, the stairs blocked by what fell down them
    I.box((-4.4, 8.4, Z + 1.9), (6.2, 1.6, 3.8), WD2, bevel=.08); I.box((-4.4, 8.4, Z + 3.9), (6.7, 2.1, .2), WD3, bevel=.05); B.collider((-4.4, 8.4, Z + 2), (6.4, 1.8, 4)); I.box((-4.4, 12.5, Z + 5), (5, .5, 4), WD3)
    for i in range(6):
        for j in range(4): I.box((-6.4 + i * .8, 12.2, Z + 3.6 + j * .9), (.66, .2, .74), srgb("17120e"))
    I.box((-5.2, 8.2, Z + 4.1), (.5, .5, .28), srgb("b09a40"), bevel=.08); h.loot.append((-3.4, 8.2, Z + 4.05))
    n2 = 9
    for k in range(n2): I.box((4.9, 4.2 + k * .95, Z + .4 + k * .8), (5.2, 1.0, .8 + .001 * k), WD3, jitter=.02)
    B.collider((4.9, 8, Z + 4), (5.4, 8.6, 8))
    for k in range(26): I.box((r.uniform(2.6, 7.2), r.uniform(3.4, 8), Z + r.uniform(.2, 4.6)), (r.uniform(1, 4.4), r.uniform(.2, .6), r.uniform(.15, .3)), r.choice((WD, WD3, PLAS)), rot=(r.uniform(-.8, .8), r.uniform(-.9, .9), r.uniform(0, 3)), jitter=.03)
    h.couch(5.0, -9.6, Z, math.pi); h.shelf(-7.2, -8, Z, math.pi / 2, 5)
    for k in range(10): a = k * .628; I.cyl((2 + math.cos(a) * 1.3, -4 + math.sin(a) * 1.3, Z + .5), (2 + math.cos(a) * 1.3, -4 + math.sin(a) * 1.3, Z + .95), .09, srgb("a08a48"), seg=6)
    I.lathe([(1.2, .42), (1.4, .42), (1.4, .54), (1.2, .54), (1.2, .42)], srgb("8a7430"), (2, -4, Z), seg=20)
    h.debris(-26, 26, -2, 2, Z, 14); h.debris(-7, 7, -12, 2, Z, 14)
    # the front: an awning, a sign that lost a letter, a brick base, roof edge with snow
    B.box((0, -Y - 2.6, Z + 8.9), (11, 5.4, .3), srgb("4a1d18"), rot=(.08, 0, 0), jitter=.02); B.box((0, -Y - 2.6, Z + 9.15), (10.8, 5.2, .3), W.SNOW, rot=(.08, 0, 0), bevel=.12)
    for s in (-1, 1): B.box((s * 5, -Y - 4.9, Z + 4.3), (.35, .35, 8.8), WD3); B.collider((s * 5, -Y - 4.9, Z + 4.3), (.4, .4, 8.8))
    B.box((0, -Y - 2.4, .3), (12, 5, .6), CONC, jitter=.03); B.collider((0, -Y - 2.5, .25), (12, 5.4, .6)); top = Z + 2 * H + 1.2
    for s in (-1, 1): B.box((0, s * Y, top + .7), (2 * X + .8, .7, 1.6), srgb("5a4a3e"), jitter=.02); B.box((0, s * Y, top + 1.6), (2 * X + .9, .95, .35), W.SNOW, bevel=.12); B.box((s * X, 0, top + .7), (.7, 2 * Y, 1.6), srgb("5a4a3e"), jitter=.02); B.box((s * X, 0, top + 1.6), (.95, 2 * Y, .35), W.SNOW, bevel=.12)
    B.box((0, 0, top + .35), (2 * X - .6, 2 * Y - .6, .9), W.SNOW, bevel=.3)
    G = {"H": ["1001", "1001", "1111", "1001", "1001"], "O": ["1111", "1001", "1001", "1001", "1111"], "T": ["1111", "0110", "0110", "0110", "0110"], "E": ["1111", "1000", "1110", "1000", "1111"], "L": ["1000", "1000", "1000", "1000", "1111"]}
    B.box((0, -Y - .1, top + 5.4), (25, .4, .3), STEEL); B.box((0, -Y - .1, top + 2.4), (25, .4, .3), STEEL); [B.box((x, .4 - Y, top + 3), (.3, .3, 6), STEEL) for x in (-12, -4, 4, 12)]
    for i, ch in enumerate("HOTEL"):
        for j, row in enumerate(G[ch]):
            for k, on in enumerate(row):
                if on == "1": sag = .5 if ch == "T" else 0; B.box((-10 + i * 5 + (k - 1.5) * .92 + sag * (j * .12), -Y - .45, top + 6 - j * .95 - sag), (.94, .45, .97), srgb("8a2018") if ch != "T" else srgb("4a2420"))
    # rooms the code may need: where the locked door hangs, where they wait, and the way out
    x6 = nums[6][0]; out = [(x6, 4.6), (x6, 0), (0, 0), (0, -Y - 6)]
    h.loot += [(-10, -8, Z + .1), (24.5, -4.6, Z + .1), (25, 5, Z + .1)]; h.spots = [(-19, 0, Z + 4.4), (4, -2, Z + 4.6), (18, 0, Z + 4.4)]; h.door = (0, -Y - 7, Z)
    h.drifts(); h.e.split(4.5)
    done(h.e, "hotel_ext", 0, amt=1.0, snow=1.0, rays=12, col=False); col = h.e.col
    done(h.i, "hotel_int", 0, amt=.8, col=False, rays=12)
    y2 = lambda p: [round(p[0], 2), round(p[2], 2), round(-p[1], 2)]
    json.dump(dict(col=col, loot=[y2(p) for p in h.loot], spots=[y2(p) for p in h.spots], door=y2(h.door), lock=y2((x6, 2.6, Z + 3.75)), wait=[y2((x6 + .6, 5.6, Z)), y2((x6 + 2.8, 8.2, Z))], way=[y2((*p, Z)) for p in out]), open(f"{OUT}/hotel.house.json", "w"))
    b = Builder(3); b.box((0, 0, 0), (3.8, .22, 7.5), srgb("5a3a28"), jitter=.01)       # the locked door, origin at its centre, boarded up outside (-Y)
    for s in (-1, 1):
        for zz, hh in ((1.7, 3.0), (-1.9, 2.8)): b.box((s * .92, -.12, zz), (1.35, .08, hh), srgb("4a2e20"), bevel=.03)
    b.box((1.45, -.2, -.3), (.3, .14, .8), srgb("a08a48"), bevel=.04); b.cyl((1.45, -.2, -.1), (1.45, -.45, -.1), .06, srgb("a08a48"), seg=8); b.cyl((1.45, -.45, -.1), (1.0, -.45, -.1), .08, srgb("a08a48"), seg=8)
    b.box((1.45, -.28, -.5), (.1, .03, .2), BLK); b.box((0, -.13, 2.4), (.9, .05, .7), srgb("a08a48"))
    for g in "afgedc": u, v, w2, h2 = {"a": (0, .22, .26, .05), "g": (0, 0, .26, .05), "d": (0, -.22, .26, .05), "f": (-.13, .11, .05, .24), "e": (-.13, -.11, .05, .24), "c": (.13, -.11, .05, .24)}[g]; b.box((u, -.17, 2.4 + v), (w2, .03, h2), BLK)
    for k in range(5): x = b.rng.uniform(-1.2, 1.2); b.box((x, -.125, b.rng.uniform(-2.6, 1)), (.05, .02, b.rng.uniform(.6, 1.6)), srgb("1c120d"), rot=(0, b.rng.uniform(-.4, .4), 0))
    done(b, "hotel_door", 1.6, ao=.3, amt=.6, col=False)

def things():
    b = Builder(5); G = srgb("c9a040")       # room key on a red tag
    b.lathe([(.2, -.05), (.34, -.05), (.34, .05), (.2, .05), (.2, -.05)], G, (0, 0, .1), seg=18, smooth=False); b.box((.75, 0, .1), (.95, .1, .1), G); b.box((1.05, .14, .1), (.12, .22, .08), G); b.box((.82, .12, .1), (.1, .18, .08), G)
    b.box((-.75, .1, .07), (.95, .5, .1), srgb("a01c14"), rot=(0, 0, .2), bevel=.03); b.lathe([(.1, -.02), (.16, -.02), (.16, .02), (.1, .02), (.1, -.02)], STEEL, (-.3, 0, .1), seg=12); done(b, "key", 0, ao=.2, amt=.15, col=False)
    b = Builder(6); C = srgb("d8d0bc")       # a roll of bandage with a loose end
    b.lathe([(.12, -.35), (.42, -.35), (.42, .35), (.12, .35), (.12, -.35)], C, (0, 0, .42), axis="X", seg=22, smooth=False); [b.lathe([(.12 + k * .06, .352), (.14 + k * .06, .356)], srgb("a59c86"), (0, 0, .42), axis="X", seg=22) for k in range(5)]
    b.box((0, .75, .04), (.68, 1.1, .05), C, rot=(.06, 0, .08)); done(b, "bandage", 0, ao=.3, amt=.3, col=False)
    b = Builder(7)      # ladder on the trailer wall with an open roof hatch above: origin on the floor at the wall (-X side), 9.4 to the ceiling
    for s in (-1, 1): b.box((0, s * .75, 5.0), (.16, .16, 10), srgb("8c7a2c"), bevel=.03)
    for k in range(10): b.cyl((0, -.75, .7 + k), (0, .75, .7 + k), .08, STEEL, seg=8)
    for s in (-1, 1): b.box((.9, s * 1.35, 9.75), (2.8, .16, .7), srgb("4a4c4e")); b.box((.9 + s * 1.35, 0, 9.75), (.16, 2.8, .7), srgb("4a4c4e"))
    b.box((.9, 0, 9.36), (2.5, 2.5, .05), srgb("14171c")); b.box((-.62, 0, 11.3), (.16, 2.7, 2.7), srgb("6f6f69"), rot=(0, -.25, 0), bevel=.05); done(b, "hatch", 2, ao=.4, amt=.6, col=False)
    b = Builder(8); I2 = srgb("26272a")      # camp stove with a pipe
    b.box((0, 0, 1.45), (1.7, 1.9, 1.9), I2, bevel=.08); [b.box((x, y, .25), (.18, .18, .5), I2) for x in (-.65, .65) for y in (-.75, .75)]; b.box((0, 0, 2.46), (1.9, 2.1, .14), srgb("35373a"), bevel=.04); b.cyl((0, -.55, 2.5), (0, -.55, 9.3), .28, srgb("3f4245"), seg=12); b.lathe([(0, 0), (.45, 0), (.5, .75), (.44, .75)], srgb("6a7a78"), (.3, .4, 2.55), seg=16); b.box((.88, 0, 1.4), (.06, 1.2, 1.1), srgb("1b1c1e"), bevel=.02); done(b, "stove", 1, ao=.4, amt=.4, col=False)
    b = Builder(9); b.box((.9, 0, 1.4), (.05, .9, .75), (1, .5, .16)); [b.box((.93, y, 1.4), (.05, .06, .8), srgb("1b1c1e")) for y in (-.3, 0, .3)]; done(b, "stove_fire", 0, ao=0, fn=None, col=False)
    b = Builder(10); g = srgb("1d4a30")      # town sign: a board on two posts
    for s in (-1, 1): b.box((s * 4.4, 0, 3.6), (.5, .4, 8), WD3, jitter=.02); b.collider((s * 4.4, 0, 3.6), (.6, .5, 8))
    b.box((0, -.25, 5.9), (11, .2, 3.6), g, jitter=.01); b.box((0, -.24, 7.6), (10.8, .24, .16), srgb("a9ada2")); b.box((0, -.24, 4.2), (10.8, .24, .16), srgb("a9ada2")); b.box((0, -.2, 7.85), (11.1, .5, .35), W.SNOW, bevel=.12); done(b, "town_sign", 1.6, ao=.2, amt=.9, snow=1)
    b = Builder(12); T2 = srgb("c9a227")       # work lamp on a tripod, two heads
    for k in range(3): a = k * 2.094 + .5; b.cyl((math.cos(a) * 1.7, math.sin(a) * 1.7, 0), (0, 0, 3.2), .09, T2, seg=7)
    b.cyl((0, 0, 2.6), (0, 0, 7.6), .1, T2, seg=8); b.box((0, 0, 7.6), (3.2, .12, .12), T2)
    for s in (-1, 1): b.box((s * 1.15, -.1, 7.7), (1.5, .5, 1.1), BLK, rot=(.35, 0, 0), bevel=.05); b.box((s * 1.15, -.42, 7.6), (1.25, .08, .85), (1, .86, .55), rot=(.35, 0, 0))
    done(b, "worklamp", 0, ao=.2, amt=.3)

if __name__ == "__main__":
    for part in sys.argv[1:]: reset(); globals()[part]()
