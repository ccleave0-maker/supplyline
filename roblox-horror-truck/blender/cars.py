"""Abandoned cars with real bodywork, and everything that hits them. Origin: ground under the middle of the car, nose towards +Y.
run: python cars.py [sedan|wagon|van|debris|plow|minigun|bench|extras]"""
from kit import *
from nature import Skin
import sys
BLK, TYRE, STEEL, DKST, CHROME, GLASS, RUST = srgb("121110"), srgb("17171a"), srgb("6f7476"), srgb("34383a"), srgb("a9aeb0"), srgb("0d1318"), srgb("6d3a1e")
def sup(t, n): c, s = math.cos(t), math.sin(t); return math.copysign(abs(c) ** (2 / n), c), math.copysign(abs(s) ** (2 / n), s)
def lerp(tab, x):
    for (a, *u), (b, *v) in zip(tab, tab[1:]):
        if x <= b: k = max(0, (x - a) / (b - a)); k = k * k * (3 - 2 * k); return [p + (q - p) * k for p, q in zip(u, v)]
    return list(tab[-1][1:])

class Car(Builder):
    """lofted shell: stations along the car, each a rounded box; dents pushed in; windows and seams painted into dense geometry"""
    def shell(self, tab, n, stations, seg, colour, dent, seed, x0=0):
        ys = [tab[0][0] + (tab[-1][0] - tab[0][0]) * i / (stations - 1) for i in range(stations)]; rows = []
        for y in ys:
            hw, lo, hi = lerp(tab, y); row = []
            for k in range(seg):
                u, w = sup(2 * math.pi * (k + .5) / seg, n); tum = 1 - .10 * max(0, w); p = Vector((hw * u * tum, y, (lo + hi) / 2 + (hi - lo) / 2 * w)); q = Vector((p.x * .4 + seed, p.y * .33, p.z * .4)); d = max(0, noise.noise(q) - .12) * dent + max(0, noise.noise(q * 2.7) - .25) * dent * .35
                row.append(p - Vector((u * .8, 0, w * .5)) * d)
            rows.append(row)
        for a, b in zip(rows, rows[1:]):
            for k in range(seg):
                j = (k + 1) % seg; m = (a[k] + b[j]) / 2; self.add([a[k], a[j], b[j], b[k]], [(3, 2, 1, 0)], colour(m, (a[j] - a[k]).cross(b[k] - a[k]).normalized()), True)
        for row, fl in ((rows[0], False), (rows[-1], True)): self.add(row, [tuple(range(seg)) if fl else tuple(range(seg))[::-1]], colour(sum(row, Vector()) / seg, Vector((0, 1 if fl else -1, 0))))
    def wheel(self, x, y, r=1.12, flat=False):
        s = 1 if x > 0 else -1; c = (x, y, r - (.18 if flat else 0)); w = .42
        self.lathe([(r * .62, -w), (r * .9, -w), (r * .99, -w * .75), (r, 0), (r * .99, w * .75), (r * .9, w), (r * .62, w)], TYRE, c, axis="X", seg=22)
        self.lathe([(r * .62, w * .9 * s), (r * .55, w * .62 * s), (r * .2, w * .72 * s), (0, w * .72 * s)][::s], STEEL, c, axis="X", seg=18)
        for k in range(5): a = k * 1.257; self.box((x + s * w * .74, y + math.cos(a) * r * .38, c[2] + math.sin(a) * r * .38), (.05, .2, .2), BLK, rot=(a, 0, 0))
    def arch(self, x, y, r=1.36):
        s = 1 if x > 0 else -1; self.cyl((x - s * .9, y, 1.12), (x + s * .012, y, 1.12), r, BLK, seg=24)
    def drift(self, y0, y1, hw, z, th, seed):      # settled snow with a rolled rim, laid over a panel. z(x, y) is the panel's height
        S = []; ny, nx = 9, 7
        for j in range(ny + 1):
            v = j / ny * 2 - 1; row = []
            for i in range(nx + 1):
                u = i / nx * 2 - 1; q = (1 - abs(u) ** 4) * (1 - abs(v) ** 4); x = u * hw * (1 - .06 * abs(v) ** 3); y = (y0 + y1) / 2 + v * (y1 - y0) / 2; row.append(Vector((x, y, z(x, y) - .06 + max(0, q) ** .4 * th * (.8 + .5 * noise.noise(Vector((x * .5 + seed, y * .45, 1)))))))
            S.append(row)
        for a, b in zip(S, S[1:]):
            for i in range(nx): self.add([a[i], a[i + 1], b[i + 1], b[i]], [(0, 1, 2, 3)], SNOW, True)

def finish(b, name, half, snow=1.0):
    me = b.build(name); bm = bmesh.new(); bm.from_mesh(me.data); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-3); bm.to_mesh(me.data); bm.free()
    def f(p, n, ao, c):
        if c[0] > .7 and c[2] > .8: return mix(c, (.60, .66, .76), .25 + (1 - ao))
        d = max(0, ridged(p, (.8, .8, .8), 3) - .52) * 1.5 * max(0, 1.4 - p.z * .3); c = mix(c, RUST, d); return mix(c, srgb("8b8d8c"), max(0, 1.9 - p.z) * .16 + max(0, fbm(p, 1.7)) * .22)      # rust, road salt
    paint(me, f, ao=.7, rays=14, dist=2.2, snow=snow); export(me, name)
    import json; k = Builder(1); k.collider((0, 0, half[2]), (half[0] * 2, half[1] * 2, half[2] * 2)); json.dump(k.col, open(f"{OUT}/{name}.col.json", "w"))

def saloon(name, seed, paintc, body, roof, glass_top, wagon):
    b = Car(seed); L = body[-1][0]; T = body[0][0]
    seam = lambda y: any(abs(y - s) < .055 for s in (-3.0, .15, 3.1))
    def cb(p, n):
        if p.z < 1.25 and abs(n.x) > .3: return DKST
        if abs(n.x) > .5 and seam(p.y) and p.z > 1.35: return BLK
        return paintc
    b.shell(body, 5.5, 66, 36, cb, .5, seed * 7.3)
    # cabin: stacked rounded outlines, leaning in towards the roof
    n = 56; z0 = 3.02; rows = []; hs = [0, .10, .22, .42, .70, .90, .97, 1.0]
    for h in hs:
        a, c, hw = [p + (q - p) * h for p, q in zip(roof[0], roof[1])]; z = z0 + (glass_top - z0) * (h ** .93); row = []
        for k in range(n): u, w = sup(2 * math.pi * (k + .5) / n, 6.5); row.append(Vector((hw * u, (a + c) / 2 + (c - a) / 2 * w, z)))
        rows.append(row)
    broke = random.Random(seed).choice((-1, 1))
    for i, (r0, r1) in enumerate(zip(rows, rows[1:])):
        for k in range(n):
            j = (k + 1) % n; m = (r0[k] + r0[j] + r1[j] + r1[k]) / 4; c, a = roof[0][1], roof[0][0]; v = (m.y - a) / (c - a); pane = 1 <= i <= 4; side = abs(m.x) > (roof[0][2] + (roof[1][2] - roof[0][2]) * hs[i]) * .93
            post = side and (v > .93 or v < .06 or abs(v - .50) < .035 or (wagon and abs(v - .24) < .03)); col = paintc if not pane or post else GLASS
            if pane and not post and side and m.x * broke > 0 and v > .5: col = srgb("050505")      # a window somebody broke
            b.add([r0[k], r0[j], r1[j], r1[k]], [(0, 1, 2, 3)], col, i > 4 or i == 0)
    b.add(rows[-1], [tuple(range(n))], paintc)
    ztop = lambda x, y: lerp(body, y)[2] - (abs(x) / 3) ** 6 * .3
    b.drift(roof[1][0] + .15, roof[1][1] - .1, roof[1][2] * .97, lambda x, y: glass_top, .85, seed); b.drift(roof[0][1] + .35, L - .55, 2.55, ztop, .55, seed + 3)
    if not wagon: b.drift(T + .4, roof[0][0] - .3, 2.5, ztop, .62, seed + 5)
    for y, z, w, cc in ((L - .02, 1.62, 5.7, CHROME), (T + .02, 1.62, 5.6, DKST)): b.box((0, y, z), (w, .42, .62), cc, bevel=.14)
    for s in (-1, 1):
        b.cyl((s * 2.05, L - .25, 2.36), (s * 2.05, L + .06, 2.36), .38, CHROME, seg=18); b.cyl((s * 2.05, L + .05, 2.36), (s * 2.05, L + .10, 2.36), .30, srgb("c9ccc4") if s != broke else BLK, seg=18)
        b.box((s * 2.15, T - .02, 2.5), (1.1, .2, .5), srgb("5a0d0b"), bevel=.06)
        b.box((s * 3.32, 2.35, 3.25), (.5, .22, .36), BLK, bevel=.07)
        for y in (-4.35, 4.45): b.arch(s * 2.93, y); b.wheel(s * 2.72, y, flat=s == broke and y > 0)
        for y in (-1.9, 1.15): b.box((s * 3.02, y, 2.72), (.09, .55, .13), CHROME, bevel=.03)
    b.box((0, L + .0, 2.32), (2.7, .14, .5), BLK, bevel=.05); [b.box((0, L + .08, 2.16 + i * .11), (2.6, .03, .035), CHROME) for i in range(4)]
    b.box((0, T - .22, 1.85), (1.15, .04, .52), srgb("b9b7a8"), bevel=0); b.cyl((1.6, T - .3, 1.05), (1.6, T + .6, 1.05), .12, DKST, seg=8)
    finish(b, name, (3.05, 7.4, (glass_top + .3) / 2))

def sedan():
    saloon("wreck", 14, srgb("2c4152"), [(-7.35, 2.35, 1.35, 2.75), (-7.0, 2.8, .98, 3.05), (-6, 2.95, .85, 3.2), (-2.5, 3.0, .8, 3.28), (2.6, 3.0, .8, 3.2), (5.6, 2.93, .85, 3.0), (6.9, 2.75, .98, 2.75), (7.35, 2.25, 1.35, 2.4)], ((-4.3, 3.15, 2.72), (-2.55, 1.25, 2.2)), 5.35, False)
def wagon():
    saloon("wreck_b", 23, srgb("5b2420"), [(-7.35, 2.6, 1.3, 3.1), (-7.0, 2.9, .98, 3.3), (-6, 2.98, .85, 3.35), (2.6, 3.0, .8, 3.3), (5.6, 2.95, .85, 3.15), (6.9, 2.8, .98, 2.95), (7.35, 2.3, 1.35, 2.6)], ((-7.0, 3.25, 2.78), (-6.3, 1.55, 2.32)), 5.85, True)
def van():
    b = Car(31); P = srgb("6b7170"); tab = [(-8.6, 2.95, 1.2, 7.7), (-8.2, 3.15, .95, 8.05), (3.6, 3.2, .92, 8.1), (4.5, 3.2, .92, 7.7), (6.5, 3.15, .95, 4.55), (7.9, 3.0, 1.05, 4.0), (8.6, 2.5, 1.35, 3.4)]
    def cv(p, n):
        if p.z < 1.35: return DKST
        if 4.35 < p.y < 6.35 and n.z > .3 and abs(p.x) < 2.62: return GLASS
        if abs(n.x) > .5 and 2.0 < p.y < 5.0 - max(0, p.z - 5.2) * .4 and 4.6 < p.z < 6.7: return GLASS
        if abs(n.x) > .5 and any(abs(p.y - s) < .07 for s in (1.6, 5.35, -2.4)): return BLK
        return mix(P, RUST, .8) if abs(n.x) > .5 and noise.noise(Vector((p.y * .35, p.z * .6, 4))) > .42 else P
    b.shell(tab, 8, 76, 40, cv, .45, 12.0); b.drift(-8.3, 3.7, 2.95, lambda x, y: 8.05, .8, 2); b.drift(6.5, 8.3, 2.6, lambda x, y: lerp(tab, y)[2], .45, 6)
    b.box((0, -8.55, 4.5), (5.2, .2, 5.6), BLK, bevel=.05)      # hollow dark back, one door hanging open
    b.box((-3.75, -9.9, 4.5), (.16, 2.7, 5.6), P, rot=(0, 0, .42), bevel=.05); b.box((1.35, -8.66, 4.5), (2.6, .14, 5.6), P, bevel=.05)
    for y, z, w, cc in ((8.55, 1.5, 6.0, BLK), (-8.7, 1.3, 6.0, DKST)): b.box((0, y, z), (w, .45, .7), cc, bevel=.12)
    for s in (-1, 1):
        b.box((s * 2.2, 8.38, 2.75), (.95, .3, .62), srgb("bfc2ba"), bevel=.08); b.box((s * 3.62, 4.6, 5.4), (.35, .2, 1.1), BLK, bevel=.06); b.box((s * 2.9, -8.68, 3.2), (.35, .12, 1.0), srgb("5a0d0b"), bevel=.04)
        for y in (-5.4, 5.7): b.arch(s * 3.13, y, 1.5); b.wheel(s * 2.92, y, 1.22, flat=s > 0 and y < 0)
    finish(b, "wreck_van", (3.25, 8.7, 4.3))

def debris():      # what comes off in a crash
    P = [srgb("2c4152"), srgb("5b2420"), srgb("6b7170")]
    b = Car(3); b.shell([(-1.9, .02, 0, .1), (-1.6, .9, 0, .16), (1.6, 1.15, 0, .2), (1.9, .5, 0, .14)], 4, 16, 14, lambda p, n: P[0], .8, 3); finish_small(b, "debris_0")      # hood
    b = Car(4); b.lathe([(.35, -.1), (.98, -.32), (1.1, -.2), (1.1, .2), (.98, .32), (.35, .1)], TYRE, (0, 0, 0), axis="Z", seg=18); b.lathe([(0, .08), (.3, .12), (.62, .22), (.66, .15)][::-1], STEEL, seg=14); finish_small(b, "debris_1")      # wheel
    b = Car(5); b.prism([(-.35, -.2), (.35, -.25), (.25, .22), (-.2, .3)], -2.2, 2.2, CHROME); b.box((1.2, .1, .1), (1.2, .5, .1), BLK, rot=(.3, .2, .4), jitter=.1); finish_small(b, "debris_2")      # bumper
    b = Car(6); r = b.rng      # plate glass and trim
    for i in range(7): p = Vector((r.gauss(0, .3), r.gauss(0, .3), r.gauss(0, .12))); b.poly([p + Vector((r.uniform(-.35, .35), r.uniform(-.35, .35), r.uniform(-.1, .1))) for _ in range(3)], r.choice((CHROME, GLASS, P[2])), True)
    ob = b.build("d"); paint(ob, None, ao=0, rays=1); export(ob, "debris_3")
def finish_small(b, name):
    ob = b.build(name); paint(ob, lambda p, n, a, c: mix(c, RUST, max(0, fbm(p, 2)) * .9), ao=.4, rays=8, dist=1); export(ob, name)

def plow():      # highway V plow: two curled mouldboards meeting in a steel prow, cutting edge, struts. origin like the bull bar's
    Y1, Y2 = srgb("a8620e"), srgb("5e2f0c"); S = Skin(); prof = [(.62, -1.75), (.30, -1.5), (.06, -1.0), (-.04, -.3), (0, .5), (.14, 1.2), (.40, 1.8), (.78, 2.2), (1.12, 2.35)]      # (forward, height): curls over at the top so nothing rides up
    n = 26; W = 6.3; reach = 5.0
    for s in (-1, 1):
        for back in (0, 1):
            rows = []
            for i in range(n + 1):
                u = i / n; x = s * u * W; y0 = reach * (1 - u) ** 1.12; row = []
                for (f, z) in prof:
                    wear = noise.noise(Vector((x * .8, z * 1.6, 4 + back))); scr = max(0, ridged(Vector((x * .5 + z * .2, z * 5, 9)), (1, 1, 1), 2) - .55) * 2.2; c = mix(mix(Y1, Y2, .4 + wear), STEEL, scr + max(0, -1.1 - z) * 1.6); c = mix(c, RUST, max(0, wear - .1) * 1.2)
                    if back: c = [q * .45 for q in c]
                    zz = z * (1 + .16 * u) + .05; row.append(S.add((x + s * .06 * back, y0 + f * .8 - back * .22 - max(0, noise.noise(Vector((x * .5, z * .5, 1)))) * .12, zz), mix(c, SNOW, .8 if z < -1.45 and wear > 0 else 0)))
                rows.append(row)
            S.rings(rows if (s > 0) == (back == 0) else [r[::-1] for r in rows], False)
    me = bpy.data.meshes.new("p"); me.from_pydata([tuple(p) for p in S.v], [], S.f); at = me.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
    for l, d in zip(me.loops, at.data): d.color = (*S.c[l.vertex_index], 1)
    me.shade_smooth(); a = link(me, "a"); b = Builder(5)
    b.cyl((0, 5.62, -1.8), (0, 5.75, 2.5), .2, STEEL, seg=12)      # prow
    for s in (-1, 1):
        for k in range(9): u = .06 + k * .105; b.box((s * u * W, reach * (1 - u) ** 1.12 + .52, -1.78), (.66, .16, .42), STEEL, rot=(0, 0, -s * math.atan(reach / W)), bevel=.03)
        for k in range(5): u = .12 + k * .2; x = s * u * W; y = reach * (1 - u) ** 1.12 - .2; b.box((x, y - .15, .3), (.2, .4, 3.4), DKST, bevel=.04)
        b.box((s * 3.0, .5, -.4), (.42, 3.0, .42), DKST, rot=(0, 0, s * .22), bevel=.05); b.box((s * 3.4, .1, 1.2), (.3, 2.4, .3), DKST, rot=(-.25, 0, s * .3), bevel=.05); b.cyl((s * 1.6, -.6, .9), (s * 1.9, 2.6, -.3), .17, CHROME, seg=10); b.cyl((s * 1.6, -.8, 1.0), (s * 1.75, 1.0, .3), .26, BLK, seg=12)
        for k in range(5): u = .16 + k * .19; x = s * u * W; y = reach * (1 - u) ** 1.12 + .75; b.cyl((x, y, 2.55), (x + s * .35, y + .75, 3.35), .13, DKST, .01, 7)
    b.box((0, -.4, .3), (8.6, .5, 1.5), DKST, bevel=.08); o2 = b.build("b"); paint(o2, lambda p, n, a, c: mix(c, RUST, max(0, fbm(p, 1.5)) * .8), ao=.5, rays=8, snow=.7)
    bpy.context.view_layer.objects.active = a; a.select_set(True); o2.select_set(True); bpy.ops.object.join(); export(a, "plow")

def minigun():      # six barrels that spin, on the open trailer. barrels: pivot on their own axis
    b = Builder(10); b.box((0, -.15, 0), (.72, 1.9, .8), DKST, bevel=.12); b.cyl((0, .7, .0), (0, 1.05, .0), .46, BLK, seg=22); b.cyl((0, -1.1, 0), (0, -1.6, 0), .34, BLK, .22, seg=18)
    b.box((-.95, .1, -.1), (.9, 1.3, 1.2), srgb("3f4a2d"), bevel=.08); b.box((-.95, .1, .56), (.96, 1.36, .12), srgb("2c351f"), bevel=.03)
    for k in range(9): a = k / 8; b.box((-.55 + .34 * a, .25, .62 + .28 * math.sin(a * 3.14)), (.07, .5, .22), srgb("b08a3a"), rot=(0, -1.2 + a * 1.2, 0), bevel=.02)      # belt
    b.cyl((.42, -.2, -.05), (.42, .55, -.05), .24, BLK, seg=14)      # motor
    for s in (-1, 1): b.cyl((s * .3, -1.7, .05), (s * .3, -1.7, .75), .075, BLK, seg=10); b.box((s * 1.3, 1.0, -.3), (1.2, .1, 1.1), mix(DKST, RUST, .3), rot=(0, 0, -s * .18), bevel=.03); [b.cyl((s * 1.3 + x, 1.06, -.3 + z), (s * 1.3 + x, 1.14, -.3 + z), .05, DKST, seg=6) for x in (-.45, .45) for z in (-.42, .42)]      # low and dark: it must not hide what you shoot at
    b.box((0, -1.7, .1), (.66, .12, .12), BLK); b.box((0, .3, .5), (.08, .9, .1), BLK); b.box((0, .7, .66), (.05, .05, .3), BLK); ob = b.build("g"); paint(ob, lambda p, n, a, c: mix(c, STEEL, max(0, a - .9) * 2 * max(0, fbm(p, 4))), ao=.5, rays=12, dist=.6); export(ob, "turret_gun")
    b = Builder(11)
    for k in range(6): a = k * math.pi / 3; x, z = math.cos(a) * .24, math.sin(a) * .24; b.cyl((x, 0, z), (x, 3.7, z), .085, STEEL, seg=10); b.cyl((x, 3.7, z), (x, 3.72, z), .05, BLK, seg=8)
    for y, r in ((.05, .36), (1.5, .37), (3.2, .37)): b.cyl((0, y, 0), (0, y + .16, 0), r, BLK, seg=22)
    b.cyl((0, 0, 0), (0, 3.4, 0), .07, DKST, seg=8); ob = b.build("b"); paint(ob, None, ao=.4, rays=10, dist=.4); export(ob, "turret_barrels")

def bench():      # small things the new recipes bolt on. each has its pivot where the game mounts it
    b = Builder(2)      # cage over the windshield, 8.6 x 3.4, stands in the XZ plane facing +Y
    for z in (-1.6, 1.6): b.cyl((-4.2, 0, z), (4.2, 0, z), .11, DKST, seg=9)
    for i in range(9): x = -4.2 + i * 1.05; b.cyl((x, 0, -1.6), (x, .28, 0), .065, DKST, seg=7, cap=False); b.cyl((x, .28, 0), (x, 0, 1.6), .065, DKST, seg=7, cap=False)
    b.cyl((-4.2, .28, 0), (4.2, .28, 0), .07, DKST, seg=7); ob = b.build("c"); paint(ob, lambda p, n, a, c: mix(c, RUST, max(0, fbm(p, 1.2)) * .8), ao=.2, rays=6); export(ob, "cage")
    b = Builder(3); C = srgb("9a5a22")      # coils and battery for the live rear door
    for s in (-1, 1):
        for k in range(8): z = -3.4 + k * .95; b.cyl((s * 2.5, 0, z), (s * 2.5, 0, z + .5), .2, C, seg=12); b.cyl((s * 2.5, 0, z + .5), (s * 2.5, 0, z + .95), .11, BLK, seg=8)
    for k in range(4): z = -2.8 + k * 1.85; b.cyl((-2.5, .05, z), (2.5, .05, z + .5), .05, CHROME, seg=6)
    b.box((0, 0, 3.75), (2.2, .6, .7), srgb("2a3238"), bevel=.08); b.box((.5, .32, 3.8), (.4, .05, .25), srgb("d0a020")); ob = b.build("s"); paint(ob, None, ao=.4, rays=8, dist=.6); export(ob, "shockdoor")
    b = Builder(4)      # flare gun, grip at the origin, barrel towards +Y
    b.box((0, -.08, -.18), (.13, .22, .5), srgb("2a1c14"), rot=(.25, 0, 0), bevel=.03); b.box((0, .12, .12), (.17, .5, .2), srgb("a4441a"), bevel=.04); b.cyl((0, .3, .16), (0, .95, .16), .13, srgb("a4441a"), .145, seg=16); b.cyl((0, .95, .16), (0, .96, .16), .1, BLK, seg=14); b.box((0, .06, -.04), (.04, .2, .16), BLK, bevel=.01); ob = b.build("f"); paint(ob, None, ao=.4, rays=10, dist=.3); export(ob, "gun_flare")

def extras():      # gunner's armor round the minigun, and the magnet that hangs off the last bumper
    b = Builder(6); A = mix(DKST, srgb("4a4f42"), .5)
    for s in (-1, 1):
        b.box((s * 2.55, .75, -.2), (1.7, .16, 2.4), A, rot=(0, 0, -s * .42), bevel=.05); b.box((s * 3.35, -.75, .1), (.16, 2.3, 3.0), A, rot=(0, 0, s * .1), bevel=.05); b.cyl((0, .1, -.95), (s * 2.0, .72, -.75), .1, STEEL, seg=8); b.cyl((0, -.2, -1.05), (s * 3.3, -.75, -.7), .1, STEEL, seg=8)
        for x, z in ((-.65, -.95), (.65, -.95), (-.65, .95), (.65, .95)): b.cyl((s * 2.55 + x, .86 - s * x * .44 * s * s, -.2 + z), (s * 2.55 + x, 1.0 - s * x * .44, -.2 + z), .08, STEEL, seg=6)
    ob = b.build("g"); paint(ob, lambda p, n, a, c: mix(mix(c, RUST, max(0, fbm(p, 1.4)) * .9), STEEL, max(0, a - .9) * 1.5 * max(0, fbm(p, 5))), ao=.5, rays=10, dist=1); export(ob, "gun_shield")
    b = Builder(7); b.cyl((0, 0, 0), (0, 0, -.55), 1.15, srgb("7a2018"), seg=30); b.cyl((0, 0, -.55), (0, 0, -.7), .95, STEEL, seg=30); b.cyl((0, 0, .0), (0, 0, .3), .5, BLK, seg=18)
    for k in range(3): a = k * 2.094; b.cyl((math.cos(a) * .95, math.sin(a) * .95, .02), (0, 0, 1.3), .05, CHROME, seg=6)
    b.cyl((0, 0, 1.25), (0, 0, 2.0), .07, DKST, seg=7); b.box((0, 1.1, 2.0), (.3, 2.6, .3), DKST, bevel=.05); b.box((0, 2.2, 1.2), (.3, .3, 1.8), DKST, bevel=.05)
    ob = b.build("m"); paint(ob, lambda p, n, a, c: mix(c, RUST, max(0, fbm(p, 1.6)) * .9), ao=.5, rays=10, dist=1); export(ob, "magnet")

if __name__ == "__main__":
    for part in sys.argv[1:] or ["sedan", "wagon", "van", "debris", "plow", "minigun", "bench", "extras"]: reset(); globals()[part]()
