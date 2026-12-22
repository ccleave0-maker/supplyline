"""The secret chests and the coins in them. Front is -Y, so it faces +Z in the game."""
from world import *
OAK, OAK2, IRON, GOLD, GOLD2 = srgb("4a3222"), srgb("38261a"), srgb("3b3e42"), srgb("d9a520"), srgb("a87a12")

def lid(b, wood, band, W, D, hinge, open_):
    """A rounded plank lid, hinged along the back edge."""
    R = Matrix.Rotation(math.radians(-108) if open_ else 0, 3, "X"); r = D / 2; n = 9; at = Vector((0, r, 0))
    def q(x, a, k): v = Vector((x, -math.cos(a) * k, math.sin(a) * k * .82)); return R @ (v - at) + Vector((0, hinge[0], hinge[1]))
    def shell(x0, x1, k0, k1, c, vary=0):
        for i in range(n):
            a, a2 = math.pi * i / n + .012, math.pi * (i + 1) / n - .012; f = 1 + b.rng.uniform(-vary, vary); cc = tuple(min(1, t * f) for t in c)
            o = [q(x, t, k) for k in (k1, k0) for x in (x0, x1) for t in (a, a2)]
            b.add(o, [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)], cc)
    shell(-W / 2, W / 2, r - .1, r, wood, .22)
    for x in (-W / 2 + .06, -W * .22, W * .22, W / 2 - .06): shell(x - .07, x + .07, r - .12, r + .035, band, .05)
    for s in (-1, 1):       # end boards
        for x, out in ((s * (W / 2 - .04), s), (s * (W / 2 - .1), -s)): pts = [q(x, math.pi * i / n, r - .04) for i in range(n + 1)]; b.poly(pts[::-1] if out > 0 else pts, wood)
    for x in (-W / 2 + .06, -W * .22, W * .22, W / 2 - .06):
        for i in (1, 3, 5, 7): c = q(x, math.pi * (i + .5) / n, r + .04); b.box(c, (.07, .07, .07), tuple(min(1, t * 1.22) for t in band), bevel=.02)
    c = q(0, .1, r + .06); b.box(c, (.34, .1, .3), band, rot=(R.to_euler().x, 0, 0), bevel=.03)

def chest(name, seed, wood, band, open_):
    b = Builder(seed); W, D, H = 2.3, 1.45, .98; r = b.rng
    for i in range(4):
        z = .1 + H / 4 * (i + .5); f = lambda: (lambda u: tuple(min(1, k * u) for k in wood))(1 + r.uniform(-.22, .22))
        for s in (-1, 1): b.box((0, s * (D / 2 - .05), z), (W, .1, H / 4 - .018), f(), bevel=.012); b.box((s * (W / 2 - .05), 0, z), (.1, D, H / 4 - .018), f(), bevel=.012)
    b.box((0, 0, .1), (W + .1, D + .1, .14), band, bevel=.03); b.box((0, 0, .25), (W - .15, D - .15, .06), OAK2)
    for x in (-W / 2 + .06, -W * .22, W * .22, W / 2 - .06):
        for s in (-1, 1): b.box((x, s * (D / 2 + .012), .1 + H / 2), (.14, .05, H), band, bevel=.012); [b.box((x, s * (D / 2 + .05), z), (.07, .05, .07), tuple(min(1, t * 1.22) for t in band), bevel=.02) for z in (.3, .62, .94)]
    for s in (-1, 1):
        b.box((s * (W / 2 + .012), 0, .1 + H - .06), (.05, D, .12), band, bevel=.012); b.box((s * (W / 2 + .04), 0, .72), (.06, .5, .1), band, bevel=.02)      # rim, handle
        pts = [Vector((s * (W / 2 + .1), -.24 + .06 * k, .7 - .16 * math.sin(math.pi * k / 8))) for k in range(9)]; [b.cyl(p, q, .03, band, seg=6) for p, q in zip(pts, pts[1:])]
        b.box((0, s * (D / 2 + .012), .1 + H - .05), (W, .05, .1), band, bevel=.012)
    if not open_: b.box((0, -D / 2 - .09, .88), (.4, .12, .46), band, bevel=.04); b.cyl((0, -D / 2 - .16, .92), (0, -D / 2 - .14, .92), .06, BLK, seg=10); b.box((0, -D / 2 - .15, .82), (.05, .03, .14), BLK)
    else:
        for i in range(110):      # a heap of coins, higher in the middle
            x, y = r.uniform(-.98, .98), r.uniform(-.55, .55); z = .62 + .34 * (1 - (x / 1.05) ** 2) * (1 - (y / .62) ** 2) + r.uniform(-.05, .05); n = Vector((r.gauss(0, .45), r.gauss(0, .45), 1)).normalized() * .025
            b.cyl(Vector((x, y, z)) - n, Vector((x, y, z)) + n, .12, mix(GOLD, GOLD2, r.random() * .8), seg=10, smooth=False)
        b.box((0, 0, .5), (W - .25, D - .25, .5), GOLD2)
        for x, y, c in ((-.5, .1, "8c1220"), (.42, -.2, "1c6a4a"), (.1, .3, "274c9a")): b.lathe([(0, -.12), (.13, .02), (.09, .09), (0, .09)], srgb(c), (x, y, 1.02), seg=6, smooth=False)
    lid(b, wood, band, W, D, (D / 2, .1 + H), open_)
    done(b, name, .4, ao=.6, dist=.8, amt=.22 if band is GOLD else .45, col=False)

def chests():
    chest("chest_shut", 1, OAK, IRON, False); chest("chest_open", 1, OAK, IRON, True)
    chest("chest_gold_shut", 2, srgb("4a1218"), GOLD, False); chest("chest_gold_open", 2, srgb("4a1218"), GOLD, True)
def coin():
    b = Builder(5); b.lathe([(0, -.045), (.24, -.045), (.3, -.06), (.33, -.04), (.33, .04), (.3, .06), (.24, .045), (0, .045)], GOLD, seg=22)
    b.box((0, 0, .055), (.09, .26, .03), GOLD2, bevel=.01); b.box((0, 0, -.055), (.09, .26, .03), GOLD2, bevel=.01); done(b, "coin", .3, ao=.3, dist=.3, amt=.1)

if __name__ == "__main__":
    for part in sys.argv[1:]: reset(); globals()[part]()
