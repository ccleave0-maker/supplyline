from kit import *
import sys, json
WD, WD2, WD3 = srgb("5b5148"), srgb("6e5a45"), srgb("3d342b"); PAINT = srgb("8c8b80"); ROOF = srgb("2f2c2b"); BRICK = srgb("5e3428"); PLAS = srgb("7d7665"); STEEL = srgb("7c8083"); BLK = srgb("121214"); RUST = srgb("6b3a1f"); CONC = srgb("6c6a64")
MUD, GRASS, GRASS2 = srgb("3a2f22"), srgb("333a22"), srgb("4a4a2a")

def rot(p, n, ao, c, amt=1.0):   # decay: mould, water stains, dirt climbing from the ground
    if c[2] > .82 and c[2] > c[0] + .05: return tuple(q * (.95 + .08 * noise.noise(p * .8)) for q in c)     # snow stays clean
    k = max(0, fbm(p, .6)) * .8 + max(0, .75 - ao) * .7 + max(0, 1.6 - p.z) * .25 + max(0, ridged(p, (2, 2, .35), 3) - .6) * 1.2
    c = mix(c, srgb("1c1813"), k * amt); return mix(c, srgb("37402a"), max(0, fbm(p + Vector((5, 2, 8)), 1.3) - .15) * .9 * amt)

def done(b, name, sub=0, fn=rot, ao=.75, dist=2.5, rays=12, amt=1.0, col=True, snow=0, **k):
    ob = b.build(name, sub); paint(ob, (lambda p, n, a, c: fn(p, n, a, c, amt)) if fn else None, ao=ao, dist=dist, rays=rays, snow=snow); export(ob, name, colliders=b.col if (col and b.col) else None, **k)

# ------------------------------------------------------------ buildings
class House:
    """Walls are planked both sides with openings; colliders follow the same boxes. Interior and exterior are separate meshes."""
    def __init__(self, name, seed):
        self.name = name; self.e = Builder(seed); self.i = Builder(seed + 50); self.loot = []; self.spots = []; self.r = self.e.rng; self.door = None
    def wall(self, a, b, z0, h, openings=(), t=.3, outside=1, inner=False, ec=PAINT, ic=PLAS):
        """a->b in plan. openings: (start, width, sill, top). outside=+1 when the exterior is to the left of a->b."""
        a, b = Vector((*a, 0)), Vector((*b, 0)); L = (b - a).length; d = (b - a) / L; n = Vector((-d.y, d.x, 0)) * outside; ang = math.atan2(d.y, d.x)
        xs = sorted({0, L, *[o[0] for o in openings], *[o[0] + o[1] for o in openings]})
        for x0, x1 in zip(xs, xs[1:]):
            m = (x0 + x1) / 2; op = next((o for o in openings if o[0] <= m <= o[0] + o[1]), None)
            for lo, hi in ([(z0, z0 + h)] if not op else [(z0, z0 + op[2]), (z0 + op[3], z0 + h)]):
                if hi - lo < .05: continue
                c = a + d * m; self.e.collider((c.x, c.y, (lo + hi) / 2), (x1 - x0, t, hi - lo), (0, 0, ang))
                for side, B, col in ((1, self.i if inner else self.e, ic if inner else ec), (-1, self.i, ic)):
                    z = lo
                    while z < hi - .02:
                        w = min(.62 if side > 0 and not inner else .9, hi - z)
                        if not (self.r.random() < .035 and z > z0 + 2 and side > 0 and not inner):   # missing boards
                            q = c + n * side * t * .42; B.box((q.x, q.y, z + w / 2), (x1 - x0 - .01, t * .2, w - .025), col, rot=(self.r.uniform(-.02, .02), self.r.gauss(0, .003), ang), jitter=.008)
                        z += w
        if not inner and z0 < 1.2:
            k = 0; W = 2.0
            while k * W < L - .1:
                xa, xb = k * W, min(L, (k + 1) * W); k += 1
                if any(o[2] < .5 and xb > o[0] - .8 and xa < o[0] + o[1] + .8 for o in openings): continue
                hh = lambda x: .75 + z0 + .7 * noise.noise(Vector((a + d * x) * .21)); ww = lambda x: 2.4 + 1.1 * noise.noise(Vector((a + d * x) * .17 + Vector((9, 0, 0))))
                P = lambda x, o, z: a + d * x + n * (t * .5 + o) + Vector((0, 0, z)); vs = [q for x in (xa, xb) for q in (P(x, 0, hh(x)), P(x, ww(x) * .4, hh(x) * .5), P(x, ww(x), -.15))]
                fs = [(0, 1, 4, 3), (1, 2, 5, 4)]; nn = (vs[1] - vs[0]).cross(vs[4] - vs[0]); self.e.add(vs, fs if nn.z > 0 else [f[::-1] for f in fs], SNOW, True)
        for o in openings:   # frames
            for x in (o[0], o[0] + o[1]):
                c = a + d * x; self.e.box((c.x, c.y, z0 + (o[2] + o[3]) / 2), (.22, t * 1.5, o[3] - o[2] + .2), WD3, rot=(0, 0, ang))
            c = a + d * (o[0] + o[1] / 2); self.e.box((c.x, c.y, z0 + o[3] + .08), (o[1] + .3, t * 1.6, .22), WD3, rot=(0, 0, ang))
            if o[2] > .5:
                self.e.box((c.x, c.y, z0 + o[2]), (o[1] + .3, t * 1.8, .16), WD3, rot=(0, 0, ang))
                for k in range(self.r.choice((1, 2, 3))):    # boarded windows
                    zz = z0 + o[2] + (o[3] - o[2]) * (k + .6) / 3.2; q = c + n * t * .7; self.e.box((q.x, q.y, zz), (o[1] + .7, .1, .5), WD, rot=(0, self.r.uniform(-.25, .25), ang), jitter=.03)
                self.e.collider((c.x, c.y, z0 + (o[2] + o[3]) / 2), (o[1], t, o[3] - o[2]), (0, 0, ang))
    def floor(self, x0, x1, y0, y1, z, col=WD2, collide=True, hole=None):
        x = x0
        while x < x1 - .05:
            w = min(self.r.uniform(.6, .85), x1 - x); segs = [(y0, y1)]
            if hole and hole[0] < x + w / 2 < hole[1]: segs = [(y0, hole[2]), (hole[3], y1)]
            for a, b in segs:
                if b - a > .1: self.i.box((x + w / 2, (a + b) / 2, z - .08), (w - .03, b - a, .16), col, jitter=.012)
            x += w
        if collide:
            if not hole: self.e.collider(((x0 + x1) / 2, (y0 + y1) / 2, z - .3), (x1 - x0, y1 - y0, .6))
            else:
                for X0, X1, Y0, Y1 in ((x0, hole[0], y0, y1), (hole[1], x1, y0, y1), (hole[0], hole[1], y0, hole[2]), (hole[0], hole[1], hole[3], y1)):
                    if X1 - X0 > .1 and Y1 - Y0 > .1: self.e.collider(((X0 + X1) / 2, (Y0 + Y1) / 2, z - .3), (X1 - X0, Y1 - Y0, .6))
    def roof(self, x0, x1, y0, y1, z, rise, over=1.2):
        hw = (y1 - y0) / 2 + over; ym = (y0 + y1) / 2; sl = math.hypot(hw, rise); an = math.atan2(rise, hw)
        for s in (-1, 1):
            n = 9
            for k in range(n):
                x = x0 - over
                t = (k + .5) / n; yy = ym + s * hw * (1 - t); zz = z - rise * over / hw * 0 + rise * t
                while x < x1 + over:
                    w = self.r.uniform(2.4, 4.2); w = min(w, x1 + over - x)
                    if self.r.random() > .06: self.e.box((x + w / 2, yy, zz + .06 * (k % 2)), (w - .03, sl / n * 1.14, .14), ROOF, rot=(-s * an, 0, 0), jitter=.03)
                    x += w
            self.e.collider(((x0 + x1) / 2, ym + s * hw / 2, z + rise / 2), (x1 - x0 + 2 * over, sl, .3), (-s * an, 0, 0))
            nu, nv = int((x1 - x0) / 1.7), 8; vs = []; up = Vector((0, s * math.sin(an), math.cos(an)))      # a heavy, uneven blanket, slid off in places
            for lay in (1, 0):
                for j in range(nv + 1):
                    for i in range(nu + 1):
                        x = x0 - over - .15 + (x1 - x0 + 2 * over + .3) * i / nu; t = -.05 + 1.05 * j / nv; q = Vector((x * .22, s * t * 3, z)); th = .42 + .5 * noise.noise(q) + .2 * noise.noise(q * 3.1)
                        if j < nv: t += (.05 * noise.noise(Vector((x * .5, s * 9, 1))) + max(0, noise.noise(Vector((x * .13, s * 5, z + 3)))) * .5) * (1 - j / nv)
                        vs.append(Vector((x, ym + s * hw * (1 - t), z + rise * t)) + up * (.12 + max(.1, th) * lay * (.55 if j == 0 else 1)))
            w = nu + 1; m = w * (nv + 1); fl = lambda q: q if s > 0 else q[::-1]
            self.e.add(vs, [fl((j * w + i, (j + 1) * w + i, (j + 1) * w + i + 1, j * w + i + 1)) for j in range(nv) for i in range(nu)] + [fl((i, i + 1, m + i + 1, m + i)) for i in range(nu)] + [fl((j * w + e, j * w + e + m, (j + 1) * w + e + m, (j + 1) * w + e)) if e == 0 else fl((j * w + e, (j + 1) * w + e, (j + 1) * w + e + m, j * w + e + m)) for j in range(nv) for e in (0, nu)], SNOW, True)
            x = x0
            while x <= x1 + .01: self.i.box((x, ym + s * hw / 2, z + rise / 2 - .25), (.25, sl, .4), WD3, rot=(-s * an, 0, 0)); x += 3
        for x in (x0, x1):
            k = 0
            while k * .62 < rise - .1: ww = 2 * (hw - over * .8) * (1 - (k + .5) * .62 / rise); self.e.box((x, ym, z + k * .62 + .31), (.2, ww, .6), PAINT, jitter=.012); k += 1
        self.e.box(((x0 + x1) / 2, ym, z + rise + .1), (x1 - x0 + 2 * over, .5, .2), ROOF)
    # furniture (goes in the interior mesh, with colliders)
    def table(self, x, y, z, a=0, sx=2.6, sy=4.2):
        R = Matrix.Rotation(a, 3, "Z"); self.i.box((x, y, z + 2.6), (sx, sy, .18), WD2, rot=(0, 0, a), jitter=.02)
        for u in (-1, 1):
            for v in (-1, 1): q = R @ Vector((u * (sx / 2 - .2), v * (sy / 2 - .2), 0)); self.i.box((x + q.x, y + q.y, z + 1.25), (.22, .22, 2.5), WD3)
        self.e.collider((x, y, z + 1.35), (sx, sy, 2.7), (0, 0, a)); self.loot.append((x, y, z + 2.72))
        for _ in range(4): q = R @ Vector((self.r.uniform(-sx, sx) * .35, self.r.uniform(-sy, sy) * .4, 0)); self.i.cyl((x + q.x, y + q.y, z + 2.69), (x + q.x, y + q.y, z + 2.69 + self.r.uniform(.15, .6)), .12, self.r.choice((srgb("3f5a44"), srgb("8a8375"), srgb("5a2a20"))), seg=8)
    def chair(self, x, y, z, a, fallen=False):
        s0 = len(self.i.v); B = self.i
        B.box((0, 0, 1.5), (1.4, 1.4, .14), WD2); B.box((0, -.65, 2.7), (1.3, .12, 1.5), WD2)
        for u in (-1, 1):
            for v in (-1, 1): B.box((u * .58, v * .58, .75), (.15, .15, 1.5), WD3)
        M = Matrix.Translation((x, y, z + (.65 if fallen else 0))) @ Matrix.Rotation(a, 4, "Z") @ (Matrix.Rotation(math.pi / 2, 4, "X") if fallen else Matrix())
        for k in range(s0, len(B.v)): B.v[k] = M @ B.v[k]
    def shelf(self, x, y, z, a, w=4.5, h=7):
        R = Matrix.Rotation(a, 3, "Z"); B = self.i
        for s in (-1, 1): q = R @ Vector((s * w / 2, 0, 0)); B.box((x + q.x, y + q.y, z + h / 2), (.16, 1.4, h), WD3, rot=(0, 0, a))
        q = R @ Vector((0, .65, 0)); B.box((x + q.x, y + q.y, z + h / 2), (w, .1, h), WD3, rot=(0, 0, a))
        for k in range(4):
            zz = z + .3 + k * (h - .5) / 3.3; B.box((x, y, zz), (w, 1.3, .14), WD2, rot=(0, self.r.uniform(-.03, .03), a), jitter=.01)
            for _ in range(5):
                u = self.r.uniform(-w * .42, w * .42); hh = self.r.uniform(.4, 1.1); q = R @ Vector((u, 0, 0)); B.box((x + q.x, y + q.y, zz + .07 + hh / 2), (self.r.uniform(.15, .6), .7, hh), self.r.choice((srgb("4a2a24"), srgb("2c3a44"), srgb("5b5540"), srgb("34422e"))), rot=(0, 0, a + self.r.uniform(-.3, .3)), jitter=.02)
        self.e.collider((x, y, z + h / 2), (w, 1.5, h), (0, 0, a)); q = R @ Vector((0, -1.6, 0)); self.loot.append((x + q.x, y + q.y, z + .1))
    def bed(self, x, y, z, a):
        R = Matrix.Rotation(a, 3, "Z"); f = lambda p: tuple(Vector((x, y, z)) + R @ Vector(p)); B = self.i
        B.box(f((0, 0, .9)), (4, 6.8, .5), WD3, rot=(0, 0, a)); B.box(f((0, .1, 1.45)), (3.8, 6.4, .8), srgb("6a6455"), rot=(.02, 0, a), bevel=.2); B.box(f((0, 3.5, 2.2)), (4.2, .25, 3.6), WD2, rot=(0, 0, a), jitter=.02); B.box(f((-.8, 2.5, 2.0)), (1.6, 1.1, .4), srgb("8a8470"), rot=(.1, 0, a + .2), bevel=.15)
        B.box(f((.4, -1.2, 1.9)), (3.6, 3.4, .16), srgb("3c1f1c"), rot=(.03, .04, a + .1), jitter=.06)
        self.e.collider(f((0, 0, 1)), (4, 7, 2), (0, 0, a)); self.loot.append(f((2.9, 1.5, .1)))
    def couch(self, x, y, z, a):
        R = Matrix.Rotation(a, 3, "Z"); f = lambda p: tuple(Vector((x, y, z)) + R @ Vector(p)); C = srgb("4b3b2c"); B = self.i
        B.box(f((0, 0, 1)), (6, 2.6, 1.1), C, rot=(0, 0, a), bevel=.2); B.box(f((0, 1.1, 2.2)), (6, .7, 2.4), C, rot=(-.12, 0, a), bevel=.22)
        for s in (-1, 1): B.box(f((s * 2.9, 0, 1.5)), (.7, 2.6, 2.0), C, rot=(0, 0, a), bevel=.2)
        self.e.collider(f((0, .2, 1.2)), (6.4, 2.8, 2.4), (0, 0, a)); self.loot.append(f((0, -2.0, .1)))
    def debris(self, x0, x1, y0, y1, z, n):
        for _ in range(n): self.i.box((self.r.uniform(x0, x1), self.r.uniform(y0, y1), z + .06), (self.r.uniform(.3, 2.6), self.r.uniform(.15, .5), .1), self.r.choice((WD, WD3, PLAS)), rot=(self.r.uniform(-.05, .05), 0, self.r.uniform(0, 3)), jitter=.02)
    def save(self, sub=2.6):
        done(self.e, self.name + "_ext", sub, amt=1.0, snow=1.1); ob_col = self.e.col; self.i.col = []; done(self.i, self.name + "_int", sub, amt=.8, col=False)
        y2 = lambda p: [round(p[0], 2), round(p[2], 2), round(-p[1], 2)]
        json.dump(dict(col=ob_col, loot=[y2(p) for p in self.loot], spots=[y2(p) for p in self.spots], door=y2(self.door)), open(f"{OUT}/{self.name}.house.json", "w"))

# Every house faces the road with its front door on -Y (game +Z ... placed by code), floor at z=.7
Z = .7
def house_a():   # single storey farmhouse, living room + bedroom + kitchen
    h = House("house_a", 11); X, Y, H = 14, 9.5, 9
    h.e.box((0, 0, .3), (2 * X + .2, 2 * Y + .2, .6), CONC, jitter=.02); h.floor(-X, X, -Y, Y, Z)
    h.wall((-X, -Y), (X, -Y), Z, H, [(4, 3.6, 2.8, 6.6), (11.5, 4.2, 0, 7.6), (20, 3.6, 2.8, 6.6)], outside=-1)
    h.wall((-X, Y), (X, Y), Z, H, [(5, 3.4, 2.8, 6.4), (19.5, 3.4, 2.8, 6.4)], outside=1)
    h.wall((-X, -Y), (-X, Y), Z, H, [(7.5, 3.6, 2.8, 6.6)], outside=1); h.wall((X, -Y), (X, Y), Z, H, [(3, 3.4, 2.8, 6.4)], outside=-1)
    h.wall((3.5, -Y), (3.5, Y), Z, H, [(11.5, 4.2, 0, 7.6)], outside=1, inner=True); h.wall((-X, 2.2), (3.5, 2.2), Z, H, [(9.5, 4.2, 0, 7.6)], outside=1, inner=True)
    h.i.box((0, 0, Z + H + .05), (2 * X, 2 * Y, .1), srgb("5c5648")); h.e.collider((0, 0, Z + H + .15), (2 * X, 2 * Y, .3)); h.roof(-X, X, -Y, Y, Z + H, 6)
    for x in (-5, 0, 5): h.e.box((x - .4, -Y - 5.6, Z + 3.9), (.4, .4, 7.8), WD3)                       # porch
    h.floor(-6, 5.6, -Y - 6, -Y, Z, WD); h.e.box((-.2, -Y - 3, Z + 8.0), (12.4, 6.8, .2), ROOF, rot=(.1, 0, 0), jitter=.02); h.e.box((-.4, -Y - 7, .28), (5, 2, .35), WD, jitter=.02); h.e.collider((-.4, -Y - 7.1, .1), (5, 2.4, .7))
    h.e.box((X + .9, 3, 8), (2.2, 3.2, 17), BRICK, jitter=.02); h.e.collider((X + .9, 3, 8), (2.2, 3.2, 17))
    h.e.box((-3.6, -Y - 1.6, Z + 3.7), (.2, 3.9, 7.2), WD, rot=(0, .05, .35), jitter=.03)                # door hanging open
    h.couch(-9.6, 0.2, Z, 0); h.table(-10.5, -5.2, Z, .1); h.chair(-8, -5.6, Z, 1.4); h.chair(-6.6, -2.2, Z, .6, True); h.shelf(2.5, -5.5, Z, -math.pi / 2)
    h.table(-9, 6.4, Z, math.pi / 2, 2.4, 5); h.shelf(-13, 6.0, Z, math.pi / 2, 4); h.chair(-3.4, 6.5, Z, 2.6); h.bed(11, 4.2, Z, 0); h.shelf(12.9, -4.4, Z, -math.pi / 2, 4.6); h.table(6.2, -7, Z, 0, 2.2, 3); h.debris(-13, 13, -8, 8, Z, 26)
    h.loot += [(0, 0, Z + .1), (6, 7.5, Z + .1), (-1, 8, Z + .1)]; h.spots = [(8.5, -1, Z + 4.4), (-7, 5.4, Z + 4.4), (-3, -3, Z + 4.6)]; h.door = (-.4, -Y - 9, Z); h.save()
def house_b():   # two storeys with a staircase
    h = House("house_b", 23); X, Y, H = 11.5, 11, 8.6; EC = srgb("5f6a63")
    h.e.box((0, 0, .3), (2 * X + .2, 2 * Y + .2, .6), CONC, jitter=.02); h.floor(-X, X, -Y, Y, Z); hole = (-11, -6.4, -3.5, 9)
    for f in (0, 1):
        z = Z + f * (H + .5); dr = [(9.4, 4.2, 0, 7.4)] if f == 0 else [(9.8, 3.4, 2.6, 6.4)]
        h.wall((-X, -Y), (X, -Y), z, H, [(2.6, 3.4, 2.6, 6.4), *dr, (17, 3.4, 2.6, 6.4)], outside=-1, ec=EC); h.wall((-X, Y), (X, Y), z, H, [(14, 3.4, 2.6, 6.4)], outside=1, ec=EC)
        h.wall((-X, -Y), (-X, Y), z, H, [(3, 3.4, 2.6, 6.4)], outside=1, ec=EC); h.wall((X, -Y), (X, Y), z, H, [(4, 3.4, 2.6, 6.4), (14, 3.4, 2.6, 6.4)], outside=-1, ec=EC)
        h.wall((-1, 1.2), (X, 1.2), z, H, [(2.2, 4.2, 0, 7.4)], outside=1, inner=True)
    z2 = Z + H + .5; h.floor(-X, X, -Y, Y, z2, WD2, True, hole)
    h.i.box((0, 0, z2 - .32), (.01, .01, .01), WD); n = 17
    for k in range(n):
        y = -3.3 + k * (12.0 / n); zz = Z + (k + 1) * (z2 - Z) / n; h.i.box((-8.8, y, zz - .08), (4.4, 12.0 / n + .12, .16), WD2, jitter=.015); h.i.box((-8.8, y - .33, zz - .32), (4.4, .08, .5), WD3)
    a = math.atan2(z2 - Z, 12.0); h.e.collider((-8.8, 2.4, (Z + z2) / 2 - .1), (4.4, math.hypot(12, z2 - Z), .3), (a, 0, 0))
    for k in range(9): h.i.box((-6.4, -3 + k * 1.45, Z + 2.6 + k * 1.1), (.12, .12, 3.0), WD3)
    h.i.box((0, 0, z2 + H + .05), (2 * X, 2 * Y, .1), srgb("5c5648")); h.e.collider((0, 0, z2 + H + .15), (2 * X, 2 * Y, .3)); h.roof(-X, X, -Y, Y, z2 + H, 7)
    h.e.box((0, -Y - 1.5, .3), (6, 3, .6), CONC, jitter=.03); h.e.collider((0, -Y - 1.6, .25), (6, 3.4, .6)); h.e.box((0, -Y - 2, Z + 8.3), (7, 4, .2), ROOF, rot=(.1, 0, 0)); [h.e.box((s * 2.9, -Y - 3.4, Z + 3.9), (.35, .35, 7.8), WD3) for s in (-1, 1)]
    h.couch(5.5, -3.0, Z, 0); h.table(5.5, -7.8, Z, math.pi / 2); h.shelf(10.6, -6, Z, -math.pi / 2, 4); h.chair(1.5, -7.6, Z, 1.2, True); h.table(6.5, 7, Z, 0, 3, 5); h.chair(4, 7, Z, 1.57); h.shelf(10.6, 6.5, Z, -math.pi / 2, 5)
    h.bed(8.6, -5.8, z2, 0); h.shelf(-3, -10, z2, math.pi, 4.4); h.bed(8.6, 6.6, z2, 0); h.table(1.2, 9, z2, 0, 2.2, 3); h.debris(-4, 11, -10, 10, Z, 16); h.debris(-4, 11, -10, 10, z2, 14)
    h.loot += [(-9, -7, Z + .1), (-2, 9.5, Z + .1), (-9, -8, z2 + .1), (-3, 4, z2 + .1)]; h.spots = [(4, 5, z2 + 4.4), (2, -4.5, z2 + 4.4), (3, 5, Z + 4.4)]; h.door = (0, -Y - 7, Z); h.save(4.5)
def station():   # gas station: shop, canopy, pumps. always has fuel
    h = House("station", 37); X, Y, H = 13, 8, 10; W = srgb("8f8a7d")
    h.e.box((0, 0, .3), (2 * X + .4, 2 * Y + .4, .6), CONC, jitter=.02); h.floor(-X, X, -Y, Y, Z, srgb("6d6a60"))
    h.wall((-X, -Y), (X, -Y), Z, H, [(2, 7, 2.2, 7.6), (10.9, 4.4, 0, 7.8), (17, 7, 2.2, 7.6)], outside=-1, ec=W); h.wall((-X, Y), (X, Y), Z, H, [], outside=1, ec=W); h.wall((-X, -Y), (-X, Y), Z, H, [], outside=1, ec=W); h.wall((X, -Y), (X, Y), Z, H, [(6, 3, 5, 7.6)], outside=-1, ec=W)
    h.e.box((0, 0, Z + H + .3), (2 * X + 1.4, 2 * Y + 1.4, .6), srgb("4c4a45"), jitter=.02); h.i.box((0, 0, Z + H - .05), (2 * X, 2 * Y, .08), srgb("6c685c")); h.e.collider((0, 0, Z + H + .3), (2 * X + 1, 2 * Y + 1, .6)); h.e.box((0, -Y - .5, Z + H - .4), (2 * X + .6, .5, 1.6), srgb("6b1f18"), jitter=.02)
    for c, s in (((0, 0, Z + H + .75), (2 * X + 1.2, 2 * Y + 1.2, .5)), ((0, -Y - 13, 14.15), (23.7, 12.7, .5))): h.e.box(c, s, SNOW, bevel=.18)
    cy = -Y - 13; h.e.box((0, cy, 13.4), (24, 13, 1.1), W, jitter=.03); h.e.box((0, cy - 6.6, 13.4), (24.2, .2, 1.3), srgb("6b1f18")); h.e.collider((0, cy, 13.4), (24, 13, 1.1))
    for s in (-1, 1):
        h.e.box((s * 8, cy, .35), (4.5, 7.5, .5), CONC, jitter=.03); h.e.collider((s * 8, cy, .3), (4.5, 7.5, .6)); h.e.cyl((s * 8, cy, .3), (s * 8, cy, 13), .35, STEEL, seg=12); h.e.collider((s * 8, cy, 6), (.8, .8, 12))
        q = (s * 8, cy - 2.3); h.e.box((*q, 3.2), (1.8, 1.2, 5.2), srgb("6e2219"), bevel=.08); h.e.box((q[0], q[1] - .62, 4.6), (1.3, .06, 1.2), BLK); h.e.box((q[0], q[1] + .62, 4.6), (1.3, .06, 1.2), BLK); h.e.box((*q, 6.1), (2.0, 1.3, .7), W, bevel=.1); h.e.collider((*q, 3.2), (1.8, 1.2, 5.4))
        pts = [Vector((q[0] + .95, q[1], 4.6 - 2.6 * math.sin(math.pi * k / 8) + k * -.02)) + Vector((.5 * math.sin(math.pi * k / 8), k * .1, 0)) for k in range(9)]
        for a, b in zip(pts, pts[1:]): h.e.cyl(a, b, .07, BLK, seg=6)
    h.shelf(-8, -1.5, Z, 0, 6, 5.5); h.shelf(-8, 3, Z, math.pi, 6, 5.5); h.shelf(8.5, 7.1, Z, 0, 7, 6.5); h.table(6, -1.5, Z, math.pi / 2, 2.4, 6); h.chair(6, 1.6, Z, 3.0); h.debris(-12, 12, -7, 7, Z, 18)
    h.loot += [(0, 6, Z + .1), (-11.8, 6, Z + .1), (11.5, -5, Z + .1), (-1, -4, Z + .1)]; h.spots = [(0, 3, Z + 4.6), (-3, 5.5, Z + 4.4), (9.5, 3.5, Z + 4.4)]; h.door = (0, -Y - 4, Z)
    h.save()
    y2 = [[8, 3, -(cy - 2.3)], [-8, 3, -(cy - 2.3)]]; d = json.load(open(f"{OUT}/station.house.json")); d["pumps"] = y2; json.dump(d, open(f"{OUT}/station.house.json", "w"))
def barn():
    h = House("barn", 41); X, Y, H = 11, 14, 11; R = srgb("54241c")
    h.floor(-X, X, -Y, Y, .35, srgb("463a28")); h.wall((-X, -Y), (X, -Y), .3, H, [(6.5, 9, 0, 9.4)], outside=-1, ec=R, ic=WD); h.wall((-X, Y), (X, Y), .3, H, [(8.5, 5, 0, 7.8)], outside=1, ec=R, ic=WD); h.wall((-X, -Y), (-X, Y), .3, H, [], outside=1, ec=R, ic=WD); h.wall((X, -Y), (X, Y), .3, H, [(12, 4, 5, 8)], outside=-1, ec=R, ic=WD)
    i0 = len(h.i.v); n0 = len(h.e.v)     # gable along Y: build roof rotated by swapping axes
    h.roof(-Y, Y, -X, X, H + .3, 8, 1.0)
    for k in range(n0, len(h.e.v)): v = h.e.v[k]; h.e.v[k] = Vector((-v.y, v.x, v.z))
    m = len(h.e.col)
    for q in h.e.col[-2:]:
        x, yy, z, *_ = q; bx, by = x, -z; q[0], q[2] = round(-by, 3), round(-bx, 3)
        from mathutils import Quaternion
        o = Quaternion((math.cos(math.pi / 4), 0, math.sin(math.pi / 4), 0)) @ Quaternion((q[9], q[6], q[7], q[8])); q[6:10] = [round(k, 5) for k in (o.x, o.y, o.z, o.w)]
    n1 = range(i0, len(h.i.v))
    for k in n1: v = h.i.v[k]; h.i.v[k] = Vector((-v.y, v.x, v.z))
    for s in (-1, 1):
        for y in (-7, 0, 7): h.i.box((s * 6, y, 6), (.6, .6, 11.4), WD3, jitter=.02); h.e.collider((s * 6, y, 6), (.6, .6, 11.4))
    for x, y, z in ((-9, 10, 0), (-9, 6.6, 0), (-6.4, 10.2, 0), (-9, 8.4, 2.6), (9, 11, 0), (8.6, -9, 0)): h.i.box((x, y, z + 1.7), (2.4, 3.3, 2.5), srgb("6d5a2e"), rot=(0, 0, h.r.uniform(-.1, .1)), jitter=.08); h.e.collider((x, y, z + 1.7), (2.4, 3.3, 2.5))
    h.table(-9, -5, .35, 0, 2.4, 6); h.shelf(9.8, 1, .35, -math.pi / 2, 6, 6); h.debris(-10, 10, -13, 13, .35, 22); h.loot += [(0, 8, .45), (7, 12, .45), (-8, -12, .45), (3, -3, .45)]; h.spots = [(0, 5, 5), (-4, -4, 5.4), (5, 10, 5)]; h.door = (0, -Y - 5, .3); h.save(3)

# ------------------------------------------------------------ road + ground + forest
LANES = (8.75, 18.25, 27.75); EDGE = 39.0     # three lanes each way, 9.5 wide, a buried median, wide shoulders
def ruts(ax, w):    # 0 = bare wet asphalt in the wheel tracks, 1 = packed snow
    s = 1.0
    for i, c in enumerate(LANES):
        for o in (-2.7, 2.7): s = min(s, max(0, min(1, (abs(ax - c - o) - .55 + w * .5) / .8)) + (.0, .06, .3)[i])
    return min(1, s)
def sheet(name, W, cols, height, colour, ny=40, L=64.0, over=2.0):    # a strip that repeats every 64 studs and overlaps its neighbours in bends
    nx = len(cols) - 1; vs = []; T = lambda y: (math.sin(2 * math.pi * y / L), math.cos(2 * math.pi * y / L))
    for j in range(ny + 1):
        y = -L / 2 - over + (L + 2 * over) * j / ny; u, v = T(y)
        for x in cols: vs.append((x, y, height(x, u, v, y)))
    b = Builder(1); b.add(vs, [(j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i) for j in range(ny) for i in range(nx)], (.2, .2, .2), True); ob = b.build(name)
    paint(ob, lambda p, n, ao, c0: colour(p, *T(p.y)), ao=0, rays=1); export(ob, name)
WET, ICE, PACK, DIRTY = srgb("1b1c20"), srgb("3b424b"), (.60, .64, .70), srgb("6d6a66")
def road():     # a six lane highway, 78 across, under packed snow
    hx = sorted({0, 1.4, 2.8, 3.7, 4.0, 4.35, 4.7, *[c + o for c in LANES for o in (-3.9, -3.4, -2.7, -2.0, -1.5, 0, 1.5, 2.0, 2.7, 3.4, 3.9)], 13.35, 13.65, 22.85, 23.15, 32.35, 32.7, 33.6, 35, 36.6, 38, EDGE}); cols = [-x for x in hx[:0:-1]] + hx
    def snow(x, u, v):
        a = abs(x); w = noise.fractal(Vector((x * .3, u * .75, v * .75)), 1, 2, 3); s = ruts(a, w * 1.2) + max(0, noise.noise(Vector((x * .05 + 4, u * .8, v * .8))) - .2) * 1.6
        return max(0, min(1, max(s, (a - 32.6) / 1.5, (4.4 - a) / .8))), w
    def z(x, u, v, y):
        s, w = snow(x, u, v); a = abs(x); return .13 * s + max(0, 1 - (a / 4.4) ** 2) * (.75 + .45 * w) + max(0, a - 35) * .05
    def f(p, u, v):
        s, w = snow(p.x, u, v); a = abs(p.x); g = noise.noise(Vector((p.x * .8, u * 9, v * 9))); road = mix(WET, ICE, .45 + w * 1.2); worn = .55 + g * .9
        dash = (p.y + 34) % 32 < 13
        if 3.95 < a < 4.4: road = mix(road, srgb("9a7a1c"), worn); s *= .6
        if (13.3 < a < 13.7 or 22.8 < a < 23.2) and dash or 32.3 < a < 32.75: road = mix(road, srgb("b9b8ae"), worn); s *= .55
        c = mix(PACK, SNOW, .4 + w + (.5 if a > 34 or a < 4 else 0)); c = mix(c, DIRTY, max(0, .28 - abs(s - .55)) * .9 + (.12 if 5 < a < 32 else 0)); return tuple(q * (.95 + .1 * g) for q in mix(road, c, s))
    sheet("road", 78, cols, z, f)
def lot():      # the lobby's forecourt: trodden snow over old asphalt
    cols = [-41 + i * 82 / 46 for i in range(47)]; k = lambda x, u, v: max(0, min(1, .62 + 1.5 * noise.fractal(Vector((x * .07, u * 1.5, v * 1.5)), 1, 2, 4)))
    def f(p, u, v): s = k(p.x, u, v); g = noise.noise(Vector((p.x * .9, u * 9, v * 9))); return tuple(q * (.94 + .12 * g) for q in mix(mix(WET, ICE, .5 + g), mix(PACK, SNOW, s), s))
    sheet("lot", 82, cols, lambda x, u, v, y: .12 * k(x, u, v) - .02, f, 38)
def ground():   # 80-long x 520-wide snowfield tiles with matching edges, plowed bank along the road
    for k in range(2):
        L = 80.0; W = 260.0; xs = [38.4, 39.6, 40.8, 42, 43.2, 44.4, 45.8, 47.4] + [49.5 + (W - 49.5) * (i / 24) ** 1.5 for i in range(25)]; ny = 20
        b = Builder(3); vs = []; X = [-x for x in xs[::-1]] + xs; nx = len(X); cut = len(xs) - 1
        for j in range(ny + 1):
            for x in X:
                y = -L / 2 + L * j / ny; a = abs(x); edge = max(0, min(1, (31 - abs(y)) / 8)); far = min(1, max(0, a - 49) / 14); q = Vector((x * .06, y * .06, k * 7))
                bank = math.exp(-((a - 42.8) / 2.1) ** 2) * (1.25 + .9 * noise.noise(Vector((x * .3, y * .22, k * 5))) * edge)
                vs.append((x, y, -.1 + bank + ((noise.noise(q) * .55 + noise.noise(q * 3.3) * .16) * edge - .05) * far))
        b.add(vs, [(j * nx + i, j * nx + i + 1, (j + 1) * nx + i + 1, (j + 1) * nx + i) for j in range(ny) for i in range(nx - 1) if i != cut], SNOW, True); ob = b.build("g")
        def f(p, n, ao, c0):
            a = abs(p.x); g = noise.fractal(Vector((p.x * .07, p.y * .07, k * 9)), 1, 2, 4); h = noise.noise(Vector((p.x * .9, p.y * .9, 3))); e = max(0, min(1, (30 - abs(p.y)) / 9)); g *= e; h *= .35 + .65 * e; c = mix(SNOW, (.58, .64, .74), .3 + g)
            c = mix(c, DIRTY, max(0, 1 - abs(a - 41.6) / 3) * (.35 + h * .5)); c = mix(c, GRASS2, max(0, h - .42) * 1.6 * (1 if a > 50 else 0)); return tuple(q * (.94 + .1 * h) for q in c)
        paint(ob, f, ao=0, rays=1); export(ob, f"ground_{k}")
def trees():
    BK, BK2 = srgb("33281f"), srgb("55483b"); ND, ND2 = srgb("1b2618"), srgb("35432a")
    for k, (H, seed, dead) in enumerate(((34, 1, .1), (27, 2, .35), (42, 3, .05))):
        b = Builder(seed); r = b.rng; pts = smooth_curve([((0, 0, -.5), 1.0), ((.2, .1, H * .3), .75), ((-.15, .2, H * .65), .45), ((.1, 0, H), .06)], 3); bk = lambda: mix(BK, BK2, r.random())
        for (p, q), (p2, q2) in zip(pts, pts[1:]): b.cyl(p, p2, q[0], BK, q2[0], 9, cap=False)
        for i in range(5): a = i * 1.26 + r.random(); b.cyl((0, 0, .9), (math.cos(a) * 2, math.sin(a) * 2, -.4), .4, BK, .1, 6)
        n = int(H * 1.7)
        for i in range(n):
            t = .16 + .82 * i / n; z = H * t; a = i * 2.4 + r.uniform(-.4, .4); L = (1 - t) * H * .27 + 1.0; L *= r.uniform(.65, 1.1); o = Vector((math.cos(a), math.sin(a), 0)); base = Vector((0, 0, z)); tip = base + o * L + Vector((0, 0, -L * .34)); b.cyl(base, tip, .12, bk(), .02, 4, cap=False)
            if t < .3 and r.random() < .7 or r.random() < dead: continue
            sd = Vector((-o.y, o.x, 0)); m = 5     # drooping needle fans, crossed
            for j in range(m):
                u0 = .15 + .8 * j / m; p = base.lerp(tip, u0); w = (1 - u0 * .55) * L * .34; col = mix(ND, ND2, r.random() * .8 + .2 * t)
                for s in (-1, 1): e = p + sd * s * w + o * L * .24 + Vector((0, 0, -w * .55 + r.uniform(-.1, .1))); b.poly([p, p + o * L * .24 + Vector((0, 0, -.08 * L)), e], col, True)
        ob = b.build("t"); paint(ob, lambda p, n, a, c: tuple(q * (.55 + .5 * min(1, math.hypot(p.x, p.y) / 4)) for q in c), ao=.2, rays=4, dist=3, snow=1.25, sky=False); export(ob, f"pine_{k}")
    for k in range(2):   # bare dead trees that look like hands
        b = Builder(20 + k); r = b.rng
        def limb(p, d, L, w, dep):
            q = p; 
            for i in range(3): e = (d + Vector((r.gauss(0, .16), r.gauss(0, .16), r.gauss(.05, .12)))).normalized(); q2 = q + e * L / 3; b.cyl(q, q2, w * (1 - i * .22), mix(BK2, srgb("6b6055"), r.random()), w * (1 - (i + 1) * .22), 7 if dep < 2 else 4, cap=False); q = q2; d = e
            if dep < 4:
                for _ in range(3 if dep else 4): a = r.uniform(0, 6.28); limb(q, (d + Vector((math.cos(a), math.sin(a), r.uniform(-.1, .5))) * .85).normalized(), L * r.uniform(.55, .78), w * .42, dep + 1)
        limb(Vector((0, 0, -.5)), Vector((.05, 0, 1)), 11 + 3 * k, .85, 0); ob = b.build("d"); paint(ob, lambda p, n, a, c: mix(c, BK, max(0, ridged(p, (3, 3, .5)) - .4)), ao=.2, rays=4, snow=1.3, sky=False); export(ob, f"dead_{k}")
    b = Builder(31); r = b.rng      # grass clump + fern-like weeds
    for i in range(46):
        a = r.uniform(0, 6.28); d = r.uniform(0, 1.7) ** 1.0; p = Vector((math.cos(a) * d, math.sin(a) * d, -.1)); h = r.uniform(.7, 2.3) * (1.1 - d * .3); L = Vector((r.gauss(0, .35), r.gauss(0, .35), 0)); w = Vector((-math.sin(a * 3), math.cos(a * 3), 0)) * .06; c = mix(srgb("5a5236"), srgb("8a8462"), r.random())
        m = p + L * .35 * h + Vector((0, 0, h * .62)); t = p + L * h + Vector((0, 0, h)); b.poly([p - w, p + w, m + w * .7, m - w * .7], tuple(q * .6 for q in c), True); b.poly([m - w * .7, m + w * .7, t], c, True)
    ob = b.build("g"); paint(ob, None, ao=0, rays=1); export(ob, "grass")
    b = Builder(32); r = b.rng
    for i in range(170):
        a = r.uniform(0, 6.28); e = r.uniform(.1, 1.5); o = Vector((math.cos(a) * math.cos(e), math.sin(a) * math.cos(e), math.sin(e) * 1.1)) * r.uniform(1.0, 2.2); s = r.uniform(.25, .5); u = o.orthogonal().normalized() * s; v = o.cross(u).normalized() * s * .6; c = mix(srgb("20281a"), srgb("4a4a2c"), r.random()); b.poly([o - u, o - v, o + u, o + v], c, True)
        if i % 9 == 0: b.cyl((0, 0, 0), o, .06, BK, .02, 4, cap=False)
    ob = b.build("b"); paint(ob, None, ao=.4, rays=8, dist=1, snow=1.2, sky=False); export(ob, "bush")
    for k in range(2):
        r = random.Random(50 + k)
        def rk(bm):
            for _ in range(6): ball(bm, (r.gauss(0, .5), r.gauss(0, .5), r.uniform(-.1, .5)), (r.uniform(.6, 1.1), r.uniform(.6, 1.1), r.uniform(.5, .8)), u=8, v=6)
        ob = sculpt(rk, .12, 2, 320, lambda p, n: (ridged(p, (1, 1, 1)) - .5) * .25); paint(ob, lambda p, n, a, c: mix(mix(srgb("4a4844"), srgb("2c2a28"), .5 + fbm(p, 1.4)), srgb("333c24"), max(0, n.z - .4)), rays=8, snow=1.5); export(ob, f"rock_{k}")

def props():
    b = Builder(1)      # leaning telephone pole
    b.cyl((0, 0, -.5), (.5, 0, 30), .5, WD3, .36, 10); b.box((.45, 0, 27.5), (8.5, .35, .45), WD3, jitter=.02); b.box((.42, 0, 25.4), (6.5, .3, .4), WD3, jitter=.02)
    for x in (-3.7, -2, 2.6, 4.3): b.cyl((x, 0, 27.7), (x, 0, 28.4), .13, srgb("3d5a52"), .18, 8)
    b.cyl((1.3, 0, 23), (1.3, 0, 25), .6, STEEL, seg=12); b.collider((.2, 0, 10), (1, 1, 21)); done(b, "pole", 4, ao=.3, snow=1)
    b = Builder(2)      # guard rail, 16 long
    for i in range(3): b.box((0, -5.4 + i * 5.4, 1.1), (.4, .5, 2.6), WD3, jitter=.03)
    b.prism([(.3, 1.3), (.5, 1.5), (.3, 1.75), (.5, 2.0), (.3, 2.25), (.22, 2.25), (.4, 2.0), (.22, 1.75), (.4, 1.5), (.22, 1.3)], -8, 8, STEEL, axis="Y"); b.collider((.2, 0, 1.3), (.6, 16, 2.6)); done(b, "rail", 2, amt=1.4, snow=1.2)
    b = Builder(3)      # broken fence 12 long
    for i in range(3): b.box((0, -5 + i * 5, 1.7), (.35, .35, 4), WD, rot=(b.rng.gauss(0, .12), b.rng.gauss(0, .12), 0), jitter=.03)
    for z in (1.3, 2.6): 
        for i in range(2): 
            if b.rng.random() < .85: b.box((.2, -2.5 + i * 5, z), (.12, 5.2, .45), WD, rot=(b.rng.gauss(0, .06), 0, 0), jitter=.03)
    done(b, "fence", 1.5, snow=1.2)
    for nm, col, w, h in (("sign_warn", srgb("9a7a18"), 3.4, 3.4), ("sign_dist", srgb("1d4a30"), 7.5, 3.6)):
        b = Builder(4)
        if nm == "sign_warn": b.box((0, .1, 7), (w, .1, w), col, rot=(0, math.pi / 4, 0)); b.box((0, .16, 7.2), (.32, .03, 1.7), BLK); b.box((0, .16, 5.95), (.34, .03, .34), BLK); b.box((0, 0, 3.2), (.22, .16, 7.4), STEEL)
        else: b.box((0, .1, 7.4), (w, .12, h), col); [b.box((s * 2.6, 0, 3.8), (.25, .2, 8), STEEL) for s in (-1, 1)]
        done(b, nm, 1.0, amt=1.0, ao=.3, snow=1.2)
    b = Builder(5)      # burnt-out sedan
    B = srgb("4a4f55"); 
    for s in (-1, 1):
        b.prism([(-7.4, 1.0), (7.3, 1.0), (7.4, 2.4), (6.9, 3.1), (3.2, 3.5), (-4.6, 3.5), (-7.2, 3.3)], s * 2.9 - .08, s * 2.9 + .08, B)
        for y in (-4.6, 4.6): b.cyl((s * 2.55, y, .95), (s * 3.05, y, .95), 1.05, BLK, seg=14)
        b.box((s * 2.75, 1.6, 4.4), (.2, .3, 2.4), B, rot=(.6, 0, 0)); b.box((s * 2.7, -3.6, 4.4), (.2, .3, 2.4), B, rot=(-.6, 0, 0)); b.box((s * 2.7, -1, 4.4), (.2, .3, 1.9), B)
    b.box((0, -1, 5.4), (5.3, 4.2, .16), B, rot=(.03, .04, 0)); b.box((0, 5.2, 3.25), (5.7, 4.0, .14), B, rot=(-.14, 0, 0)); b.box((0, -6, 3.4), (5.7, 2.6, .14), B); b.box((0, 7.35, 1.8), (5.9, .25, 1.5), STEEL, bevel=.05); b.box((0, -7.35, 1.8), (5.9, .25, 1.4), STEEL, bevel=.05); b.box((0, 0, 1.0), (5.6, 14, .3), BLK)
    for x, y in ((-1.3, .6), (1.3, .6), (0, -2.6)): b.box((x, y, 2.3), (2.0 if y > 0 else 4.6, 1.6, .9), srgb("2a211b"), bevel=.15); b.box((x, y - .9, 3.4), (2.0 if y > 0 else 4.6, .5, 2.0), srgb("2a211b"), bevel=.15)
    b.collider((0, 0, 2), (6, 14.8, 4)); b.collider((0, -1, 4.6), (5.4, 5, 1.8))
    def cap(x, y, z, w, l, h, tilt=0):     # a lump of settled snow
        nu, nv = 7, 9; vs = []
        for j in range(nv + 1):
            for i in range(nu + 1): u, v = i / nu * 2 - 1, j / nv * 2 - 1; e = max(0, 1 - max(abs(u), abs(v)) ** 5); vs.append((x + u * w / 2, y + v * l / 2, z + v * l / 2 * tilt + e * h * (.85 + .5 * noise.noise(Vector((x + u * 2, y + v * 3, z)))) - .04))
        b.add(vs, [(j * (nu + 1) + i, j * (nu + 1) + i + 1, (j + 1) * (nu + 1) + i + 1, (j + 1) * (nu + 1) + i) for j in range(nv) for i in range(nu)], SNOW, True)
    cap(0, -1, 5.5, 5.3, 4.2, .75); cap(0, 5.2, 3.35, 5.6, 4.0, .6, -.14); cap(0, -6, 3.5, 5.6, 2.6, .6); done(b, "wreck", 1.4, amt=1.4, snow=1.1)
    b = Builder(15); B = srgb("6a6f6c")      # delivery van, left with its doors open
    for s in (-1, 1):
        b.prism([(-8.6, 1.1), (8.4, 1.1), (8.5, 3.4), (6.2, 4.3), (4.4, 7.9), (-8.6, 8.1)], s * 3.2 - .08, s * 3.2 + .08, B)
        for y in (-5.4, 5.6): b.cyl((s * 2.8, y, 1.05), (s * 3.36, y, 1.05), 1.15, BLK, seg=14)
        b.box((s * 3.3, 4.2, 5.6), (.06, 2.2, 1.7), BLK, rot=(.0, 0, 0)); b.box((s * 3.9, -10.0, 4.6), (.14, 2.9, 6.6), B, rot=(0, 0, -s * .35), jitter=.02)
    b.box((0, -2.1, 8.0), (6.4, 13, .16), B); b.box((0, 5.35, 6.05), (6.0, .12, 3.9), srgb("23282c"), rot=(.46, 0, 0)); b.box((0, 7.4, 3.85), (6.3, 2.5, .14), B, rot=(-.37, 0, 0)); b.box((0, 8.5, 2.3), (6.4, .2, 2.3), B); b.box((0, 8.7, 1.3), (6.5, .3, .8), STEEL, bevel=.05); b.box((0, 0, 1.2), (6.2, 17, .3), BLK); b.box((0, 3.4, 4.4), (6.1, .12, 6.2), srgb("34383a"))
    for q in ((-1.6, -4, 2.2, 2.2), (1.4, -6.4, 1.9, 1.7), (1.2, -2, 2.6, 2.6)): b.box((q[0], q[1], 1.35 + q[3] / 2), (q[2], q[2], q[3]), srgb("5a4630"), rot=(0, 0, q[0] * .2), jitter=.05)
    b.collider((0, 0, 4.2), (6.6, 17.2, 8.2)); cap(0, -2.1, 8.05, 6.4, 13, .8); cap(0, 7.4, 3.95, 6.1, 2.4, .5, -.37); done(b, "wreck_van", 1.8, amt=1.4, snow=1.1)
    b = Builder(6); b.box((0, 0, 1.0), (1.5, .75, 1.75), srgb("7a1a12"), bevel=.14); b.cyl((-.55, 0, 1.8), (-.95, 0, 2.35), .13, srgb("c9a227"), seg=8); b.box((.15, 0, 2.05), (.75, .16, .12), srgb("7a1a12"), bevel=.04); [b.box((x, 0, 1.9), (.12, .16, .3), srgb("7a1a12")) for x in (-.18, .48)]; [b.box((0, s * .38, 1), (1.5, .06, .14), srgb("5a120c"), rot=(0, a, 0)) for s in (-1, 1) for a in (.75, -.75)]; done(b, "jerrycan", .5, ao=.4, amt=.6)
    for k in range(3):
        b = Builder(60 + k); r = b.rng
        for i in range(13):
            c = r.choice((STEEL, RUST, srgb("4c5054"), RUST)); p = (r.gauss(0, .45), r.gauss(0, .45), r.uniform(.1, .6)); q = r.random()
            if q < .45: b.box(p, (r.uniform(.4, 1.3), r.uniform(.2, .8), r.uniform(.05, .16)), c, rot=(r.uniform(-.5, .5), r.uniform(-.5, .5), r.uniform(0, 3)), jitter=.05)
            elif q < .75: d = Vector((r.gauss(0, 1), r.gauss(0, 1), r.gauss(0, .3))).normalized() * r.uniform(.4, .8); b.cyl(Vector(p) - d, Vector(p) + d, .08, c, seg=7)
            else: b.lathe([(.16, -.08), (.42, -.08), (.42, .08), (.16, .08), (.16, -.08)], c, p, axis=r.choice("XYZ"), seg=10, smooth=False)
        done(b, f"scrap_{k}", ao=.5, dist=.7, amt=.8)
    b = Builder(7); b.box((0, 0, .5), (1.5, 1.0, .9), srgb("3c4430"), bevel=.05); b.box((0, 0, 1.0), (1.56, 1.06, .16), srgb("323a28"), bevel=.04); b.box((0, .52, .55), (.8, .04, .3), srgb("b09a40")); [b.cyl((-.5 + i * .17, -.1, 1.05), (-.5 + i * .17, -.1, 1.5), .06, srgb("b08a3a"), .045, 7) for i in range(7)]; done(b, "ammo", .5, ao=.5, amt=.4)
    b = Builder(8); b.box((0, 0, .55), (1.5, .6, 1.05), srgb("b3aea2"), bevel=.08); b.box((0, .31, .55), (.7, .03, .2), srgb("a01414")); b.box((0, .31, .55), (.2, .03, .7), srgb("a01414")); b.box((0, 0, 1.2), (.5, .12, .2), BLK, bevel=.03); done(b, "medkit", .5, ao=.4, amt=.5)
    # final barrier: concrete checkpoint across the road, two sliding gates
    b = Builder(9)
    for s in (-1, 1):
        b.box((s * 17, 0, 8), (9, 7, 16), CONC, jitter=.04); b.collider((s * 17, 0, 8), (9, 7, 16)); b.box((s * 17, 3.4, 11), (4, .3, 2.6), BLK); b.box((s * 17, 0, 16.6), (10.5, 8.5, 1), srgb("55534d"), jitter=.03)
        for k in range(16): x = s * (24 + k * 12); b.box((x, 0, 6), (11.8, 2, 13), CONC, rot=(0, 0, b.rng.gauss(0, .01)), jitter=.05); b.cyl((x - 5.9, -.6, 13), (x + 5.9, -.6, 13), .5, STEEL, seg=8)
        b.collider((s * 115, 0, 6), (188, 2.4, 13)); b.cyl((s * 14, 3.6, 14), (s * 14, 5, 14), .7, STEEL, .9, seg=14)
    b.box((0, 0, 19), (44, 5, 3), srgb("4a4842"), jitter=.05); [b.box((-11 + i * 2.75, 2.56, 19), (1.4, .1, 2.6), srgb("9a7a18") if i % 2 else BLK, rot=(0, .5, 0)) for i in range(9)]; done(b, "gate", 4, dist=4, snow=1.1)
    b = Builder(10); [b.box((0, 0, 1 + i * 1.95), (13, .7, 1.85), STEEL if i % 2 else srgb("5d5f5e"), jitter=.02) for i in range(8)]; [b.box((x, .4, 8), (.6, .3, 15.4), RUST) for x in (-5, 0, 5)]; b.collider((0, 0, 8), (13, 1, 16)); done(b, "gate_leaf", 2.2)
    # lobby ground pad ring (stand on it to host a run)
    b = Builder(11); b.box((0, 0, .1), (13, 13, .2), srgb("2b2b2d"), jitter=0); 
    for i in range(4):
        R = Matrix.Rotation(i * math.pi / 2, 3, "Z"); 
        for k in range(8): p = R @ Vector((-5.7 + k * 1.63, 6.1, .23)); b.box(p, (.95, .6, .07), srgb("a8861e") if k % 2 else BLK, rot=(0, 0, i * math.pi / 2))
    done(b, "pad", 1.6, ao=.2, amt=.6)
    b = Builder(12)     # street lamp
    b.cyl((0, 0, 0), (0, 0, 20), .32, STEEL, .2, 10); b.cyl((0, 0, 20), (0, 4.6, 21), .16, STEEL, .14, 8); b.box((0, 5.2, 21), (.9, 2.2, .4), srgb("4b4d4f"), bevel=.08); b.box((0, 5.2, 20.77), (.6, 1.6, .08), srgb("ffdf9e")); b.box((0, 0, .5), (1.2, 1.2, 1), CONC); b.collider((0, 0, 10), (.7, .7, 20)); done(b, "streetlamp", 4, ao=.2, amt=.5, snow=1.2)
    highway()

def highway():      # what makes it an interstate: overhead signs, bridges, barriers, flares
    b = Builder(70); G = srgb("5c6062")
    for x in (1.0, 41.0):
        b.cyl((x, 0, -.3), (x, 0, 28), .55, G, .45, 12); b.box((x, 0, .5), (2.2, 2.2, 1.3), CONC, bevel=.1); b.collider((x, 0, 12), (1.4, 1.4, 24))
    for z in (24.2, 27.4):
        for y in (-.9, .9): b.cyl((1, y, z), (41, y, z), .16, G, seg=6)
    for k in range(20):
        x = 1 + k * 2; b.cyl((x, .9, 24.2), (x + 2, .9, 27.4), .08, G, seg=5, cap=False); b.cyl((x + 2, -.9, 24.2), (x, -.9, 27.4), .08, G, seg=5, cap=False); b.cyl((x, -.9, 24.2), (x, .9, 27.4), .08, G, seg=5, cap=False)
    b.box((21, 0, 27.75), (39.6, 1.7, .5), SNOW, bevel=.2)
    for k in range(34): x = b.rng.uniform(2, 40); l = b.rng.uniform(.5, 2.4); b.cyl((x, b.rng.choice((-.9, .9)), 24.1), (x, 0, 24.1 - l), .11, srgb("a9bccb"), .01, 5, cap=False)
    done(b, "gantry", 6, ao=.2, amt=.7, snow=1)
    b = Builder(71); b.box((0, 0, 0), (17, .3, 7.4), srgb("1d4a30")); b.box((0, .17, 0), (16.6, .02, 7.0), srgb("a9ada2")); b.box((0, .19, 0), (16.2, .02, 6.6), srgb("1d4a30")); done(b, "gantry_sign", 1.6, ao=0, amt=.8)
    b = Builder(72); r = b.rng      # bridge over the road
    b.box((0, 0, 30), (190, 25, 3.2), CONC, jitter=.02)
    for y in (-12.2, 12.2): b.box((0, y, 33), (190, .9, 3.4), srgb("5f5d58"), jitter=.02); b.box((0, y, 34.95), (190, 1.1, .6), SNOW, bevel=.2)
    for y in (-8, -2.7, 2.7, 8): b.box((0, y, 27.6), (190, 1.5, 1.9), srgb("55534e"))
    for x in (0, -47, 47):
        for y in (-8, 0, 8): b.cyl((x, y, -.5), (x, y, 25.4), 1.5, CONC, seg=14); b.collider((x, y, 12), (3, 3, 26))
        b.box((x, 0, 26), (4, 23, 1.6), srgb("5f5d58"), jitter=.02); b.box((x, 0, .4), (5, 24, 1.6), CONC, bevel=.15)
    b.box((0, 0, 31.9), (190, 23.4, .7), SNOW)
    for k in range(80): x = r.uniform(-45, 45); s = r.choice((-1, 1)); l = r.uniform(.8, 4.2); b.cyl((x, s * 12.4, 28.5), (x, s * 12.4, 28.5 - l), .2, srgb("a9bccb"), .01, 5, cap=False)
    done(b, "overpass", 7, dist=5, amt=1.2, snow=1)
    b = Builder(73); b.prism([(-1, 0), (1, 0), (1, .5), (.45, 1.3), (.28, 3.3), (-.28, 3.3), (-.45, 1.3), (-1, .5)], -8, 8, CONC, axis="Y"); b.box((0, 0, 3.42), (.66, 15.9, .4), SNOW, bevel=.13); [b.box((s * .4, y, 2.4), (.06, 1.4, .5), srgb("9a4a14")) for s in (-1, 1) for y in (-5, 0, 5)]; done(b, "jersey", 2, amt=1.2, snow=1.2)
    b = Builder(74); b.cyl((0, 0, -.2), (0, 0, 5.4), .12, srgb("a8531a"), seg=7); b.box((0, 0, 4.9), (.34, .34, .7), srgb("d8d2c0")); b.box((0, 0, 5.45), (.4, .4, .16), SNOW); done(b, "marker", 2, ao=.1, amt=.3)
    b = Builder(75)     # road flares stuck in the bank, and their burning ends
    for x, y, a, c in ((0, 0, .2, .1), (.9, .5, -.3, .25)): b.cyl((x, y, -.4), (x + a, y + c, 2.0), .13, srgb("8a1712"), seg=8)
    done(b, "flare", .5, ao=.1, amt=.2)
    b = Builder(76)
    for x, y, a, c in ((0, 0, .2, .1), (.9, .5, -.3, .25)): p = Vector((x + a, y + c, 2.0)); b.cyl(p, p + Vector((a * .1, c * .1, .28)), .14, (1, .45, .3), .02, 7)
    done(b, "flare_tip", ao=0, fn=None)
    b = Builder(77); r = b.rng      # one drifting clump of flakes
    for k in range(9):
        c = Vector((r.uniform(-2.4, 2.4), r.uniform(-2.4, 2.4), r.uniform(-2.2, 2.2))); u = Vector((r.gauss(0, 1), r.gauss(0, 1), r.gauss(0, 1))).normalized(); v = u.orthogonal().normalized(); s = r.uniform(.05, .095); b.poly([c + (u * math.cos(q) + v * math.sin(q)) * s for q in [k2 * math.pi / 2.5 for k2 in range(5)]], (.92, .95, 1), True)
    done(b, "flake", ao=0, fn=None)

def guns():     # grip at origin, barrel along +Y
    M, MW, WS = srgb("26282b"), srgb("3d4043"), srgb("5a3820")
    def g(b, n): done(b, n, .5, ao=.5, dist=.3, amt=.35, fn=lambda p, nn, a, c, k: mix(c, srgb("6b625a"), max(0, a - .92) * 3 * .4 + max(0, fbm(p, 6) - .2) * .6))
    b = Builder(1); b.box((0, .25, .28), (.16, .95, .22), M, bevel=.03); b.box((0, .22, .12), (.14, .75, .12), MW, bevel=.02); b.box((0, -.05, -.18), (.15, .3, .62), WS, rot=(-.25, 0, 0), bevel=.03); b.cyl((0, .7, .28), (0, .78, .28), .05, BLK, seg=8); b.box((0, .18, -.05), (.05, .3, .03), M); b.box((0, .3, -.02), (.04, .03, .12), M); b.box((0, -.16, .42), (.1, .05, .05), M); b.box((0, .66, .42), (.03, .05, .05), M); [b.box((0, -.15 + i * .05, .29), (.175, .02, .18), BLK) for i in range(5)]; g(b, "gun_pistol")
    b = Builder(2); b.cyl((0, .5, .24), (0, 3.0, .24), .065, M, seg=10); b.cyl((0, .5, .1), (0, 2.6, .1), .055, MW, seg=10); b.box((0, .25, .16), (.17, 1.0, .3), M, bevel=.03); b.box((0, 1.7, .1), (.2, .8, .2), WS, bevel=.05); b.box((0, -.2, -.05), (.14, .5, .2), WS, rot=(.6, 0, 0), bevel=.04); b.box((0, -.95, -.12), (.15, 1.2, .38), WS, rot=(.14, 0, 0), bevel=.05); b.box((0, -1.56, -.2), (.16, .06, .44), BLK, bevel=.01); b.box((0, 2.95, .33), (.03, .05, .05), srgb("c9a227")); b.box((0, .15, -.06), (.04, .3, .03), M); g(b, "gun_shotgun")
    b = Builder(3); b.cyl((0, .8, .22), (0, 3.5, .22), .05, M, .04, 10); b.box((0, .3, .18), (.15, 1.5, .24), M, bevel=.03); b.box((0, 1.2, .07), (.17, 1.9, .18), WS, bevel=.05); b.box((0, -.2, -.05), (.13, .5, .2), WS, rot=(.6, 0, 0), bevel=.04); b.box((0, -1.0, -.1), (.14, 1.3, .36), WS, rot=(.12, 0, 0), bevel=.05); b.cyl((0, -.15, .52), (0, 1.15, .52), .1, BLK, seg=12); b.cyl((0, 1.1, .52), (0, 1.4, .52), .13, BLK, seg=12); b.cyl((0, -.35, .52), (0, -.1, .52), .125, BLK, seg=12); [b.box((0, y, .38), (.08, .12, .14), M) for y in (.1, .85)]; b.cyl((.05, -.1, .24), (.3, -.18, .16), .03, STEEL, seg=6); b.box((0, .55, -.12), (.12, .45, .3), M, bevel=.02); g(b, "gun_rifle")
    b = Builder(4); b.box((0, .3, .2), (.2, 1.7, .32), M, bevel=.04); b.cyl((0, 1.1, .22), (0, 2.5, .22), .055, MW, seg=10); b.box((0, 1.35, .2), (.22, .8, .26), BLK, bevel=.05); b.box((0, .55, -.3), (.13, .32, .85), M, rot=(.18, 0, 0), bevel=.03); b.box((0, -.1, -.18), (.13, .26, .55), BLK, rot=(-.3, 0, 0), bevel=.03); b.box((0, -.95, .12), (.12, .9, .28), M, bevel=.04); b.box((0, -1.4, .02), (.14, .1, .5), BLK, bevel=.02); b.box((0, .3, .42), (.09, 1.2, .08), MW); b.box((0, .1, .55), (.16, .4, .2), BLK, bevel=.03); b.cyl((0, 2.45, .22), (0, 2.75, .22), .075, BLK, seg=8); g(b, "gun_smg")
    b = Builder(5); b.cyl((0, -.7, 0), (0, .45, 0), .11, M, seg=14); b.lathe([(.11, .45), (.19, .7), (.19, .9), (.16, .9)], M, axis="Y", seg=16); [b.cyl((0, -.6 + i * .12, 0), (0, -.55 + i * .12, 0), .12, MW, seg=14) for i in range(7)]; b.lathe([(0, .85), (.16, .84)][::-1], srgb("fff3d0"), axis="Y", seg=16); b.box((0, .2, .12), (.07, .14, .04), srgb("8a1a14")); g(b, "flashlight")

if __name__ == "__main__":
    for part in sys.argv[1:]: reset(); globals()[part]()
