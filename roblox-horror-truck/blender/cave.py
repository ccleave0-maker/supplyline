"""The mountain at the end of the road: its face, the tunnels, the hall where it lives, and the rock that seals them."""
from kit import *
import sys, json
from world import done, STEEL, BLK, RUST, CONC, OUT, WET, ICE, SNOW as WSNOW
ROCK, DARK, WARM, MOSS = srgb("4a4744"), srgb("1c1a1a"), srgb("5a4a3c"), srgb("39402f")
def rock(p, n, ao, c, snowy=0):
    k = .5 + .5 * fbm(p, .06, 3); c = mix(ROCK, WARM, k * .7); c = mix(c, srgb("77726a"), max(0, ridged(p, (.05, .05, .22), 3) - .35) * .9)
    c = mix(c, DARK, max(0, .72 - ao) * 1.3 + max(0, ridged(p, (.3, .3, .3), 2) - .55) * .9); return mix(c, MOSS, max(0, fbm(p + Vector((40, 0, 0)), .11) - .22) * .8)
def rough(p, a): return a * (ridged(p, (.055, .055, .07), 4) * 1.0 + .35 * fbm(p, .21, 3)) + min(1, a / 5) * 1.5 * (ridged(p, (.22, .22, .3), 3) - .4)
def shell(name, rings, two=False, fn=rock, ao=.55, dist=9, snow=0, flip=False):
    """rings: list of closed or open point lists of equal length"""
    b = Builder(1); m = len(rings[0]); vs = [p for r in rings for p in r]; f = []
    for i in range(len(rings) - 1):
        for k in range(m - 1): q = (i * m + k, i * m + k + 1, (i + 1) * m + k + 1, (i + 1) * m + k); f.append(q[::-1] if flip else q)
    b.add(vs, f, ROCK, True); ob = b.build(name); paint(ob, fn, ao=ao, dist=dist, rays=12, snow=snow); export(ob, name)
def arch(hw, h, seg):       # half ellipse with upright feet, from right to left, x and z
    out = [(hw, -1.5), (hw * 1.01, h * .12)]
    for k in range(seg + 1): t = math.pi * k / seg; out.append((hw * math.cos(t), h * (.22 + .78 * max(0, math.sin(t)) ** .8)))
    return out + [(-hw * 1.01, h * .12), (-hw, -1.5)]
TW, TH = 34, 30          # inside of the tunnel
def bump(p, a, keep=0.0):       # pushes a wall point outwards by a rough amount, never inwards past `keep`
    c = Vector((0, p.y, 6)); d = (p - c); d.y = 0; d.normalize(); return p + d * (max(-keep, rough(p, a)))
def tunnel():       # one 64 stud tile whose ends match; feet of the walls stand on x = +-34
    ny = 34; A = arch(TW, TH, 74); rings = []
    for j in range(ny + 1):
        y = -33 + 66 * j / ny; e = min(1, (33 - abs(y)) / 10); rings.append([bump(Vector((x, y, z)), 5.0 * (.35 + .65 * e), .6) if z > -1 else Vector((x, y, z)) for x, z in A])
    shell("cave_tunnel", rings, flip=False)
    b = Builder(1); [b.collider((s * (TW + 1.5), 0, 14), (4, 66, 31)) for s in (-1, 1)]; json.dump(b.col, open(f"{OUT}/cave_tunnel.col.json", "w"))
def floor():       # bare rock with the old road still in it, 64 long, repeats
    nx, ny = 70, 26; vs = []; X = [-100 + 200 * i / nx for i in range(nx + 1)]
    n2 = lambda x, y, s: noise.noise(Vector((x * s, math.cos(2 * math.pi * y / 64) * 64 * s / 6.28, math.sin(2 * math.pi * y / 64) * 64 * s / 6.28)))
    for j in range(ny + 1):
        y = -33 + 66 * j / ny
        for x in X: r = max(0, min(1, (abs(x) - 26) / 8)); vs.append((x, y, .1 + r * (.35 + .5 * n2(x, y, .13) + .25 * n2(x, y, .4)) + max(0, abs(x) - 78) * .2))
    b = Builder(1); b.add(vs, [(j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i) for j in range(ny) for i in range(nx)], ROCK, True); ob = b.build("f")
    def col(p, n, a, c0):
        g = n2(p.x, p.y, .5); q = n2(p.x + 50, p.y, .09); c = mix(srgb("3a332c"), srgb("57504a"), .5 + g * .6 + q * .5)
        if abs(p.x) < 27 + 5 * q: c = mix(mix(WET, srgb("35343a"), .5 + g), c, max(0, .25 + q * 1.4 + max(0, abs(p.x) - 20) / 9))
        if 4.0 < abs(p.x) < 4.5 or 13.3 < abs(p.x) < 13.7 and (p.y + 34) % 32 < 13: c = mix(c, srgb("8a7430"), .5 + g)
        return c
    paint(ob, col, ao=0, rays=1); export(ob, "cave_floor")
LEN, HW, HH = 320, 92, 74
def width(y): t = abs(y) / (LEN / 2); return TW + (HW - TW) * max(0, 1 - t ** 3.2) ** .5
def height(y): t = abs(y) / (LEN / 2); return TH + (HH - TH) * max(0, 1 - t ** 2.6) ** .6
def chamber():
    ny = 84; seg = 104; rings = []
    for j in range(ny + 1):
        u = -1 + 2 * j / ny; y = (LEN / 2 + 1) * math.copysign(1 - (1 - abs(u)) ** 1.35, u); e = min(1, (LEN / 2 + 1 - abs(y)) / 16)
        rings.append([bump(Vector((x, y, z)), 13.0 * (.15 + .85 * e), 1.0) if z > -1 else Vector((x, y, z)) for x, z in arch(width(y), height(y), seg)])
    shell("cave_hall", rings, ao=.6, dist=16)
    r = random.Random(5)      # stone columns, dripstone and rubble: a second mesh, with something to hide behind
    b = Builder(5); C = lambda p, n, a, c: rock(p, n, a, c)
    def spike(x, y, z, h, w, up=True):
        k = 7; pts = []; s = 1 if up else -1; lean = Vector((r.uniform(-.12, .12), r.uniform(-.12, .12), 0))
        for i in range(k + 1): t = i / k; rad = w * (1 - t) ** 1.25 * (1 + .25 * noise.noise(Vector((x, y, i * 1.7)))) + .08; pts.append((Vector((x, y, z)) + lean * h * t + Vector((0, 0, s * h * t)), rad))
        n0 = 9; rings_ = [[p + Vector((math.cos(a) * q, math.sin(a) * q, 0)) * (1 + .22 * noise.noise(Vector((math.cos(a) * 2 + x, math.sin(a) * 2, i)))) for a in [2 * math.pi * m / n0 for m in range(n0)]] for i, (p, q) in enumerate(pts)]
        vs = [p for g in rings_ for p in g]; f = [(i * n0 + m, i * n0 + (m + 1) % n0, (i + 1) * n0 + (m + 1) % n0, (i + 1) * n0 + m) for i in range(k) for m in range(n0)]; b.add(vs, f if up else [q[::-1] for q in f], ROCK, True)
    cols = [(-52, -78, 7.5), (56, -66, 6.5), (-60, 30, 7), (50, 58, 7.5), (-40, 100, 6), (68, -4, 6)]
    for x, y, w in cols:       # full columns from floor to roof
        h = 78; spike(x, y, -.5, h * .62, w); spike(x, y, 72, h * .62, w * 1.15, False); [spike(x + r.uniform(-9, 9), y + r.uniform(-9, 9), -.4, r.uniform(3, 9), r.uniform(1.2, 2.4)) for _ in range(4)]; b.collider((x, y, 12), (w * 1.55, w * 1.55, 25))
    for _ in range(34): x, y = r.uniform(-70, 70), r.uniform(-135, 135); t = max(0, 1 - (x / width(y)) ** 2) ** .4; spike(x, y, height(y) * (.22 + .78 * t) + 3, r.uniform(7, 24), r.uniform(1.2, 3.2), False)
    for _ in range(46):
        y = r.uniform(-140, 140); s = r.choice((-1, 1)); x = s * r.uniform(max(34, width(y) * .62), width(y) * .95); spike(x, y, -.4, r.uniform(1.5, 8), r.uniform(.8, 2.4))
    done(b, "cave_stone", 0, fn=lambda p, n, a, c, amt: rock(p, n, a, c), ao=.6, dist=5, rays=10, col=False); cl = b.col
    # its nest: bones, a cage of ribs, torn metal, a heap in the back corner. origin on the floor
    b = Builder(6); BN, BN2 = srgb("b8ad94"), srgb("8a7c62"); r = b.rng
    def bone(p, d, L, w=.16): p = Vector(p); q = p + d.normalized() * L; b.cyl(p, q, w * .7, r.choice((BN, BN2)), seg=6); [b.lathe([(.01, -w * 1.2), (w * 1.3, -w * .5), (w * 1.3, w * .5), (.01, w * 1.2)], BN, e, seg=6) for e in (p, q)]
    for _ in range(120): a = r.uniform(0, 6.28); d = abs(r.gauss(0, 8)); bone((math.cos(a) * d, math.sin(a) * d, .25 + max(0, 4.2 - d * .42) * r.random()), Vector((r.gauss(0, 1), r.gauss(0, 1), r.gauss(0, .25))), r.uniform(1.2, 3.8), r.uniform(.1, .22))
    for k in range(9):         # rib cage of something huge
        y = -9 + k * 2.1; R = 5.2 * math.sin(math.pi * (k + 1.5) / 11)
        for s in (-1, 1): pts = [Vector((13 + s * R * math.sin(t), y, .2 + R * 1.15 * (1 + math.cos(t)) * .62)) for t in [math.pi * j / 9 * .92 for j in range(10)]]; [b.cyl(p, q, .3 - .02 * j, BN, .28 - .02 * j, 7) for j, (p, q) in enumerate(zip(pts, pts[1:]))]
    [b.cyl((13, -10 + k * 2.1, 1.2 + 5.5 * math.sin(math.pi * (k + 1.5) / 11)), (13, -8.4 + k * 2.1, 1.2 + 5.5 * math.sin(math.pi * (k + 1.7) / 11)), .55, BN2, seg=8) for k in range(9)]
    for _ in range(22):        # skulls
        a = r.uniform(0, 6.28); d = r.uniform(1, 11); p = Vector((math.cos(a) * d, math.sin(a) * d, .45 + max(0, 3.4 - d * .4))); b.lathe([(.02, -.42), (.3, -.36), (.42, -.05), (.4, .2), (.2, .42), (.02, .46)], BN, p, axis=r.choice("XYZ"), seg=9); b.box(p + Vector((.15, .36, .02)), (.14, .16, .16), BLK); b.box(p + Vector((-.15, .36, .02)), (.14, .16, .16), BLK)
    done(b, "cave_nest", 0, ao=.7, dist=2, rays=10, amt=.9, col=False)
    # walls as upright boxes along the outline, plus the columns
    b = Builder(1); b.col = cl; ys = [-160, -150, -136, -112, -80, -40, 0, 40, 80, 112, 136, 150, 160]
    for s in (-1, 1):
        for y0, y1 in zip(ys, ys[1:]):
            a, c = Vector((s * (width(y0) - 1.5), y0, 0)), Vector((s * (width(y1) - 1.5), y1, 0)); d = c - a; m = (a + c) / 2; n = Vector((d.y, -d.x, 0)).normalized() * (4 if (d.y * s > 0) else -4) * (1 if s * 1 else 1)
            if n.x * s < 0: n = -n
            b.collider((m.x + n.x, m.y + n.y, 30), (8, d.length + 3, 62), (0, 0, math.atan2(d.y, d.x) - math.pi / 2))
    y2 = lambda p: [round(p[0], 2), round(p[2], 2), round(-p[1], 2)]
    loot = [(-34, -60, .5), (36, -92, .5), (-46, 64, .5), (34, 92, .5), (-66, -20, .8), (62, 24, .8), (-24, 122, .5), (26, -128, .5), (-70, 70, .8), (74, -40, .8)]
    json.dump(dict(col=b.col, loot=[y2(p) for p in loot], spots=[y2(p) for p in ((-40, -40, 9), (40, 40, 9), (0, 90, 10))], door=y2((0, -170, 0)), lamps=[y2(p) for p in ((-44, -104, 0), (42, -34, 0), (-58, 4, 0), (56, 88, 0), (-36, 132, 0), (30, -128, 0))]), open(f"{OUT}/cave.house.json", "w"))
def mouth():       # the mountain's face, seen from -Y: a cliff with a hole the size of the tunnel
    A = arch(TW - .5, TH - .5, 130); m = len(A); rings = []; n = 66
    for j in range(n + 1):
        t = j / n; ring = []
        for k, (x, z) in enumerate(A):
            a = math.pi * k / (m - 1); far = Vector((262 * math.copysign(min(1, abs(math.cos(a)) * 1.42), math.cos(a)), 0, max(-2, 178 * min(1, math.sin(a) * 1.42) - 2))); e = t ** 1.5
            p = Vector((x, 0, z)).lerp(far, e); p.y = t ** 1.1 * 46 + (0 if t == 0 else -9 * math.exp(-((t - .1) / .08) ** 2)); q = p.copy()
            if t > 0: amp = min(1, t * 6); p.y -= amp * (17 * ridged(q, (.018, .03, .024), 4) + 5 * fbm(q, .09) + 3 * ridged(q, (.11, .11, .16), 3)); p.x += amp * 5 * fbm(q + Vector((9, 9, 9)), .05); p.z += (amp * 5 * fbm(q + Vector((3, 80, 9)), .05)) if z > 0 else 0
            ring.append(p)
        rings.append(ring)
    shell("cave_mouth", rings, ao=.6, dist=14, snow=1.15, flip=True)
    b = Builder(3); r = b.rng      # icicles over the entrance, and boulders at its feet
    for k in range(46): a = math.pi * r.uniform(.12, .88); x = (TW - 1.5) * math.cos(a); z = TH * (.22 + .78 * math.sin(a) ** .8) - .5; l = r.uniform(1.2, 6); b.cyl((x, -3 + r.uniform(-2, 3), z + 1), (x, -3, z - l), .34, srgb("a9bccb"), .02, 6, cap=False)
    done(b, "cave_ice", 0, ao=.1, col=False)
def boulders(name, seed, W_, H_, n, D):       # a wall of fallen rock across the tunnel
    r = random.Random(seed); b = Builder(seed)
    spots = [(-W_ + (i + .5) * 2 * W_ / 8 + r.uniform(-2, 2), 1 + k * H_ / 5 + r.uniform(-1.5, 1.5), 6.3) for k in range(6) for i in range(8) if abs(-1 + (i + .5) / 4) < 1.05 - (k / 6.2) ** 2.6]
    spots += [(r.uniform(-W_, W_), r.uniform(0, 5), r.uniform(1.6, 4)) for _ in range(n - len(spots))]
    for i_, (x, z, s0) in enumerate(spots):
        s = s0 * r.uniform(.85, 1.2); y = r.uniform(-D, D) * (.5 if s0 > 6 else 1.5); bm = bmesh.new(); bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1)
        sq = Vector((r.uniform(.8, 1.35), r.uniform(.8, 1.2), r.uniform(.65, 1))); R = Euler((r.uniform(0, 3), r.uniform(0, 3), r.uniform(0, 3))).to_matrix(); o = Vector((r.uniform(0, 99),) * 3)
        vs = [Vector((x, y, z)) + R @ (Vector((v.co.x * sq.x, v.co.y * sq.y, v.co.z * sq.z)) * s * (1 + .5 * noise.noise(v.co * 1.2 + o) + .16 * noise.noise(v.co * 3.1 + o))) for v in bm.verts]; bm.verts.index_update(); b.add(vs, [[v.index for v in f.verts] for f in bm.faces], ROCK, True); bm.free()
    done(b, name, 0, fn=lambda p, n_, a, c, amt: rock(p, n_, a, c), ao=.75, dist=5, rays=12, col=False)
def rubble(): boulders("cave_rubble", 4, 35, 29, 60, 4)

if __name__ == "__main__":
    for part in sys.argv[1:]: reset(); globals()[part]()
