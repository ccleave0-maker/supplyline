"""Snow-laden forest and open ground. Smooth continuous surfaces; every colour is painted per vertex.
run: python nature.py [pines|dead|ground|small]"""
from kit import *
import sys
BARK, BARK2 = srgb("2a211a"), srgb("5b4c3e"); GREEN, GREEN2 = srgb("121d14"), srgb("2c3d28"); DRY = srgb("4a3a26")
BLUE = (.52, .59, .70)

class Skin:
    """verts + colours + faces, smooth shaded"""
    def __init__(self): self.v = []; self.c = []; self.f = []
    def add(self, p, c): self.v.append(Vector(p)); self.c.append(c); return len(self.v) - 1
    def tri(self, a, b, c): self.f.append((a, b, c))
    def quad(self, a, b, c, d): self.f.append((a, b, c, d))
    def rings(self, rows, closed=True):
        for a, b in zip(rows, rows[1:]):
            n = len(a)
            for k in range(n if closed else n - 1): self.quad(a[k], a[(k + 1) % n], b[(k + 1) % n], b[k])
    def out(self, name):
        me = bpy.data.meshes.new(name); me.from_pydata([tuple(p) for p in self.v], [], self.f); me.update()
        at = me.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
        for l, d in zip(me.loops, at.data): d.color = (*[max(0, min(1, k)) for k in self.c[l.vertex_index]], 1)
        me.shade_smooth(); export(link(me, name), name)

def stem(S, pts, seg, bark, wind=Vector((.8, -.5, .25)), rough=.08, rim=1.0):
    """one continuous branch: rings that share vertices, bark ridges, snow plastered on its upper and windward side"""
    rows = []; up = None
    for i, (p, r) in enumerate(pts):
        a, b = pts[max(i - 1, 0)][0], pts[min(i + 1, len(pts) - 1)][0]; d = (b - a).normalized()
        if up is None: up = d.orthogonal().normalized()
        x = (up - d * up.dot(d)).normalized(); y = d.cross(x); up = x; row = []
        for k in range(seg):
            t = 2 * math.pi * k / seg; n = x * math.cos(t) + y * math.sin(t); g = ridged((math.cos(t) * 2.2, math.sin(t) * 2.2, p.z * .22 + p.x), (1, 1, 1), 3)
            q = p + n * r * (1 + rough * (g - .4) * 2.4); s = max(0, n.z - .15) * 2.2 + max(0, n.dot(wind.normalized()) - .45) * 1.7; s *= rim * (.45 + 1.1 * noise.noise(q * .8 + Vector((3, 1, 7)))+ .35)
            row.append(S.add(q, mix(mix(BARK, BARK2, bark(q, g)), SNOW, min(1, s))))
        rows.append(row)
    S.rings(rows); c = S.add(pts[-1][0], S.c[rows[-1][0]])
    for k in range(seg): S.tri(rows[-1][k], rows[-1][(k + 1) % seg], c)

def bough(S, base, out, L, W, droop, r, t, hi):
    """a drooping spruce branch under a pillow of snow: dark needles below and along the rim, snow on its back"""
    m = 6 if hi else 3; ac = (-1, -.6, 0, .6, 1) if hi else (-1, 0, 1); side = Vector((-out.y, out.x, 0)); load = max(0, min(1, r.gauss(.8, .22))); spine = []; seed = r.uniform(0, 90)
    for i in range(m + 1):
        u = i / m; spine.append(base + out * L * (u - .08 * u * u) + Vector((0, 0, L * (.10 * u - droop * u * u + .16 * u ** 5))) + side * L * .06 * math.sin(u * 3 + seed))
    prof = lambda u: W * (math.sin(math.pi * min(1, u * .82 + .16)) ** .7) * (1 - .25 * u) * (1 + .22 * math.sin(u * 17 + seed))
    lobe = lambda u, a: 1 + (.38 * math.sin(u * 23 + seed * 3 + (2.6 if a < 0 else 0)) + .3 * noise.noise(Vector((u * 9, a, seed)))) * abs(a)      # ragged rim, different on each side
    top = []; bot = []
    for i, p in enumerate(spine):
        u = i / m; w = prof(u) if i < m else W * .06; tr = []; br = []
        for a in ac:
            sag = abs(a) ** 1.6 * w * .55; lump = .5 + noise.noise(Vector((u * 5 + seed, a * 1.7, 2)))
            thick = (1 - a * a) * w * (.20 + .34 * load * lump); q = p + side * a * w * lobe(u, a) + out * abs(a) * w * .35 + Vector((0, 0, thick - sag))
            sn = load * 1.3 - abs(a) ** 2.5 * 1.05 + .5 * noise.noise(q * .9) - max(0, .16 - u) * 5; g = mix(GREEN, GREEN2, .5 + noise.noise(q * 1.4)); f = .62 + .38 * min(1, u * 1.7 + .1); c = mix([k * f for k in g], [k * (.80 + .2 * f) for k in mix(BLUE, SNOW, .35 + lump * .7)], sn); tr.append(S.add(q, c))
        for a in ((-1, 0, 1)):
            q = p + side * a * w * .97 * lobe(u, a) + out * abs(a) * w * .35 + Vector((0, 0, -abs(a) ** 1.6 * w * .55 - (1 - abs(a)) * w * .16 - .03)); br.append(S.add(q, [k * (.25 + .4 * u) for k in GREEN]))
        top.append(tr); bot.append(br)
    S.rings(top, False); S.rings([b[::-1] for b in bot], False)
    n = 13 if hi else 5      # twigs with hanging needles, thinning towards the tip
    for s in (-1, 1):
        for j in range(n):
            u = .1 + .88 * (j + r.random() * .7) / n; i = min(m - 1, int(u * m)); k = u * m - i; p = spine[i].lerp(spine[i + 1], k); w = prof(u); ln = (.5 + .75 * r.random()) * (1.15 - .5 * u) * (.7 + W * .3) * (1 if hi else 1.5)
            e = p + side * s * w * .9 * lobe(u, s) + out * w * .3 + Vector((0, 0, -w * .5)); d = (side * s * .75 + out * (.55 + .5 * r.random()) + Vector((0, 0, -.55 - .5 * r.random()))).normalized(); x = out * (.11 if hi else .28) * (1 + W * .12); c = mix(GREEN, GREEN2, r.random()); tc = mix(c, SNOW, .55 * load * r.random() + .1)
            a0, a1, tip = S.add(e - x - side * s * w * .1, c), S.add(e + x - side * s * w * .1, c), S.add(e + d * ln, tc); S.tri(a0, a1, tip) if s < 0 else S.tri(a1, a0, tip)

def pines():
    for k, (H, seed, thin, wide) in enumerate(((36, 1, .06, .20), (27, 2, .22, .235), (46, 3, .04, .165))):
        for hi in (True, False):
            r = random.Random(seed * 100); S = Skin(); lean = Vector((r.uniform(-.5, .5), r.uniform(-.5, .5), 0)); R = .55 + H * .011
            at = lambda t: lean * t * t + Vector((.18 * math.sin(t * 5 + seed), .18 * math.cos(t * 4), H * t - .8)); n = 15 if hi else 7
            pts = [(at(i / n), R * ((1 - i / n) ** .85) * (1 + .8 * math.exp(-i / n * 38) * hi) + .03) for i in range(n + 1)]
            stem(S, pts, 14 if hi else 7, lambda q, g: g * 1.2 - .1, rough=.10)
            for i in range(7 if hi else 4):      # roots under the snow line
                a = i * 2 * math.pi / (7 if hi else 4) + r.random() * .5; o = Vector((math.cos(a), math.sin(a), 0)); stem(S, [(o * R * .7 + Vector((0, 0, .75)), R * .5), (o * R * 1.7 + Vector((0, 0, .15)), R * .34), (o * R * 2.8 + Vector((0, 0, -.5)), R * .12)], 6 if hi else 4, lambda q, g: .3 + g * .4)
            z = .10 + .05 * r.random(); w = 0
            while z < .985:
                num = max(3, round((7.2 if hi else 5.4) * (1 - z * .42))); w += 1; reach = H * wide * ((1 - z) ** .82) * (.55 + .45 * min(1, z / .17)) + .55
                for j in range(num):
                    a = w * 1.1 + j * 2 * math.pi / num + r.uniform(-.28, .28); L = reach * r.choice((r.uniform(.5, .8), r.uniform(.8, 1.2))); o = Vector((math.cos(a), math.sin(a), 0)); zz = min(.99, z + r.uniform(-.022, .022))
                    if r.random() < thin + (.35 if z < .17 else 0):      # bare snapped branch
                        p = at(zz); stem(S, [(p, .10 + .012 * L), (p + o * L * .3 + Vector((0, 0, -.1 * L)), .07), (p + o * L * .6 + Vector((0, 0, -.24 * L)), .02)], 4, lambda q, g: .5); continue
                    bough(S, at(zz) + o * .1, o, L, min(1.7, .34 + L * .165), .30 + .20 * (1 - z) + r.uniform(-.05, .08), r, z, hi)
                z += (.041 if hi else .056) * (36 / H) ** .7 * (1.12 - .45 * z)
            tip = at(1); stem(S, [(tip + Vector((0, 0, -.4)), .10), (tip + Vector((0, 0, .9)), .02)], 5, lambda q, g: .2, rim=2)
            S.out(f"pine_{k}" if hi else f"pine_{k}_far")

def dead():
    for k in range(2):      # bare hardwoods: long crooked fingers with a line of snow on top of every limb
        S = Skin(); r = random.Random(40 + k)
        def limb(p, d, L, w, dep):
            n = 6 if dep == 0 else 5 if dep == 1 else 3; pts = [(p, w)]; bend = Vector((r.gauss(0, .2), r.gauss(0, .2), .10))
            for i in range(n): d = (d + bend * .5 + Vector((r.gauss(0, .15), r.gauss(0, .15), r.gauss(.02, .1)))).normalized(); p = p + d * L / n; pts.append((p, w * (1 - (i + 1) / n) ** .8 * .75 + w * .25 * (1 - (i + 1) / n) + .012))
            stem(S, pts, (12, 8, 5, 4, 3)[dep], lambda q, g: g * .9, rough=.13 if dep < 2 else 0, rim=1.15)
            if dep >= 4: return
            for j in range((5, 4, 3, 2)[dep]):
                u = r.uniform(.38, 1) if dep else r.uniform(.42, 1); i = min(n - 1, int(u * n)); q = pts[i][0].lerp(pts[i + 1][0], u * n - i); a = j * 2.4 + r.random(); x = d.orthogonal().normalized(); y = d.cross(x)
                limb(q, (d * .75 + (x * math.cos(a) + y * math.sin(a)) * r.uniform(.65, 1.05) + Vector((0, 0, .12))).normalized(), L * r.uniform(.42, .66), max(.03, w * (1 - u * .55) * .5), dep + 1)
        limb(Vector((0, 0, -.7)), Vector((.05, .02, 1)), 17 + 4 * k, .95, 0); S.out(f"dead_{k}")

def ground():      # tiles 80 long (they overlap in bends), wind-carved snow, a plowed bank by the road
    near = [38.4 + .85 * i for i in range(17)]; xs = near + [near[-1] + (260 - near[-1]) * (i / 25) ** 1.75 for i in range(1, 26)]; X = [-x for x in xs[::-1]] + xs; nx = len(X); cut = len(xs) - 1; L = 80.0; ny = 50
    for k in range(2):
        def h(x, y):
            a = abs(x); e = max(0, min(1, (33 - abs(y)) / 9)); e = e * e * (3 - 2 * e); far = max(0, min(1, (a - 47) / 12)); q = Vector((x, y, k * 37.0))
            drift = noise.noise(Vector((x * .045, y * .05, k * 7))) * .5 + noise.noise(Vector((x * .11 + y * .05, y * .16, k * 5 + 3))) * .22
            wave = ridged((x * .10 + y * .20, y * .06 - x * .03, k * 3), (1, 1, 1), 2) * .30 + noise.noise(q * .42) * .10 + noise.noise(q * .95) * .035
            lump = (.55 + .55 * noise.noise(Vector((x * .33, y * .21, k * 5))) + .30 * max(0, noise.noise(q * .85)) + .12 * noise.noise(q * 1.9))
            bank = math.exp(-((a - 43.6 - 1.1 * noise.noise(Vector((y * .09, k, side := (1 if x > 0 else 9))))* e) / 2.7) ** 2) * (1.15 + (lump - .55) * 1.6 * e)
            hill = max(0, a - 140) ** 1.35 * .035
            return -.12 + bank + ((drift + wave - .1) * e - .04) * far + hill
        S = Skin(); rows = []
        for j in range(ny + 1):
            y = -L / 2 + L * j / ny; row = []
            for x in X:
                z = h(x, y); d = 1.1; curv = (h(x + d, y) + h(x - d, y) + h(x, y + d) + h(x, y - d)) / 4 - z; a = abs(x); q = Vector((x, y, k * 11.0)); e = max(0, min(1, (31 - abs(y)) / 9))
                c = mix(SNOW, BLUE, .22 + curv * 2.4 + .28 * noise.noise(q * .06) * e); c = mix(c, (.88, .91, .95), max(0, -curv * 2.2))
                dirt = max(0, 1 - abs(a - 41.6) / 3.4) * (.34 + .5 * max(-.3, noise.noise(Vector((x * .5, y * .35, k)))) * e); c = mix(c, srgb("6f6a62"), dirt)
                row.append(S.add((x, y, z), [v * (.97 + .05 * noise.noise(q * 2.3) * e) for v in c]))
            rows.append(row)
        for a, b in zip(rows, rows[1:]):
            for i in range(nx - 1):
                if i != cut: S.quad(a[i], a[i + 1], b[i + 1], b[i])
        S.out(f"ground_{k}")

def small():
    for k in range(3):      # boulders half under a rounded cap of snow
        r = random.Random(70 + k)
        def rk(bm):
            for _ in range(7): ball(bm, (r.gauss(0, .55), r.gauss(0, .5), r.uniform(-.2, .45)), (r.uniform(.6, 1.15), r.uniform(.6, 1.15), r.uniform(.5, .85)), u=14, v=9)
        ob = sculpt(rk, .07, 3, 1500, lambda p, n: (ridged(p, (.9, .9, 1.3), 4) - .5) * .30 + (noise.cell(p * 1.7) - .5) * .06 + max(0, n.z - .45) * .30)
        paint(ob, lambda p, n, a, c: mix(mix(srgb("56524c"), srgb("272523"), .5 + fbm(p, 1.6) * 1.3), srgb("3a4430"), max(0, fbm(p, 2.4)) * .8), rays=16, dist=1.6, snow=1.9); export(ob, f"rock_{k}")
    S = Skin(); r = random.Random(31)      # dead grass standing out of the snow, bent by the wind
    for i in range(74):
        a = r.uniform(0, 6.28); d = 1.9 * r.random() ** .7; p = Vector((math.cos(a) * d, math.sin(a) * d, -.15)); h = r.uniform(.7, 2.5) * (1.1 - d * .28); L = Vector((.42 + r.gauss(0, .25), r.gauss(-.1, .28), 0)) * h; w = Vector((-math.sin(a * 3), math.cos(a * 3), 0)) * r.uniform(.018, .034); c = mix(srgb("5c4f34"), srgb("a3946a"), r.random()); rows = []
        for u in (0, .34, .68): q = p + L * u ** 1.9 + Vector((0, 0, h * (u - .12 * u ** 3))); f = .45 + .6 * u; rows.append([S.add(q - w * (1 - u * .5), [v * f for v in c]), S.add(q + w * (1 - u * .5), [v * f for v in c])])
        t = S.add(p + L + Vector((0, 0, h * .84)), mix(c, SNOW, .35)); S.rings(rows, False); S.tri(rows[-1][0], rows[-1][1], t)
    S.out("grass")
    S = Skin(); r = random.Random(32)      # thicket: many thin twigs, snow caught in the crown
    for i in range(34):
        a = r.uniform(0, 6.28); e = r.uniform(.35, 1.45); d = Vector((math.cos(a) * math.cos(e), math.sin(a) * math.cos(e), math.sin(e))); L = r.uniform(1.6, 2.9); p0 = Vector((r.gauss(0, .3), r.gauss(0, .3), -.2)); p1 = p0 + d * L * .5 + Vector((0, 0, .15)); p2 = p0 + d * L + Vector((r.gauss(0, .2), r.gauss(0, .2), -.1)); stem(S, [(p0, .055), (p1, .036), (p2, .012)], 3, lambda q, g: .5, rough=0, rim=1.3)
        for _ in range(5): u = r.uniform(.35, 1); q = p0.lerp(p2, u); e2 = q + (d + Vector((r.gauss(0, .7), r.gauss(0, .7), r.gauss(.1, .4)))).normalized() * r.uniform(.4, .95); stem(S, [(q, .022), (e2, .008)], 3, lambda q, g: .6, rough=0, rim=1.3)
    for i in range(13):
        a = r.uniform(0, 6.28); d = r.uniform(.2, 1.7); c = Vector((math.cos(a) * d, math.sin(a) * d, 2.35 - d * .62 + r.uniform(-.35, .2))); R = r.uniform(.24, .5); rows = []
        for v in range(1, 5): t = math.pi * v / 5; rows.append([S.add(c + Vector((math.cos(b) * math.sin(t) * R * 1.35, math.sin(b) * math.sin(t) * R * 1.2, math.cos(t) * R * .62)) * (1 + .3 * noise.noise(c * 3 + Vector((b, t, 0)))), mix(BLUE, SNOW, .9 - v * .16)) for b in [2 * math.pi * q / 8 for q in range(8)]])
        S.rings([w[::-1] for w in rows]); top = S.add(c + Vector((0, 0, R * .66)), SNOW); lo = S.add(c - Vector((0, 0, R * .5)), BLUE)
        for q in range(8): S.tri(rows[0][q], rows[0][(q + 1) % 8], top); S.tri(rows[-1][(q + 1) % 8], rows[-1][q], lo)
    S.out("bush")

if __name__ == "__main__":
    for part in sys.argv[1:] or ["pines", "dead", "ground", "small"]: reset(); globals()[part]()
