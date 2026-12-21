from kit import *
import sys, json
# Truck space (Blender axes here): ground z=0, box trailer front wall y=0, forward +Y. Game: forward -Z.
RED, DKRED = srgb("5e1512"), srgb("35100e"); STEEL, DKST = srgb("8b8f92"), srgb("3a3d40"); CHROME = srgb("b9bfc4"); BLK = srgb("101113"); RUST = srgb("6b3a1f")
WOODF = srgb("6d5237"); INT = srgb("2c2a28"); LEATH = srgb("3a2418"); WHITE = srgb("a8a79f"); GLOW = srgb("fff3d0"); AMBER = srgb("ff9a2a"); TAIL = srgb("b01010")
FLOOR = 4.5

def grime(p, n, ao, c, amt=1.0):
    """road dirt rising from below, rust in the noise peaks and creases"""
    k = max(0, fbm(p, .9) + .1) * .55 + max(0, .75 - ao) * .6 + max(0, (5.5 - p.z) / 5.5) * .35
    c = mix(c, srgb("2a2018"), k * amt * .8)
    r = max(0, ridged(p, (1.1, 1.1, 2.2), 4) - .62) * 3.2 + max(0, fbm(p + Vector((7, 3, 1)), 2.6) - .32) * 2
    return mix(c, mix(RUST, srgb("30180c"), .5 + fbm(p, 5)), r * amt)

def done(b, name, sub=0, col=False, ao=.7, amt=1.0, dist=2.0, rays=14, snow=0, **k):
    ob = b.build(name, sub); paint(ob, lambda p, n, a, c: grime(p, n, a, c, amt), ao=ao, dist=dist, rays=rays, snow=snow)
    export(ob, name, colliders=b.col if col else None, **k)

def rivets(b, a, c, n, nrm, r=.045, color=CHROME):
    a, c = Vector(a), Vector(c); nrm = Vector(nrm)
    for i in range(n):
        q = a.lerp(c, i / max(1, n - 1)); b.cyl(q, q + nrm * .035, r, color, r * .6, 5)

def cab():
    b = Builder(2); w = 4.5
    # frame rails, bumper, steps
    for s in (-1, 1):
        b.box((s * 1.5, 11, 3.0), (.45, 29, .9), BLK, bevel=.05)
        b.box((s * 4.1, 8.5, 2.2), (1.7, 7.5, .16), STEEL, bevel=.03); b.box((s * 4.25, 8.5, 3.6), (1.35, 7.5, .14), STEEL, bevel=.03)
        b.cyl((s * 3.9, 5.2, 2.95), (s * 3.9, 12, 2.95), .82, CHROME, seg=20)                           # fuel tanks
        for y in (6.2, 8.6, 11): b.cyl((s * 3.9, y - .1, 2.95), (s * 3.9, y + .1, 2.95), .86, DKST, seg=20)
        # exhaust stacks
        b.cyl((s * 4.75, 1.4, 4.2), (s * 4.75, 1.4, 9), .42, DKST, seg=14); b.cyl((s * 4.75, 1.4, 6), (s * 4.75, 1.4, 14.6), .3, CHROME, seg=14); b.cyl((s * 4.75, 1.4, 14.6), (s * 4.75, .9, 15.6), .3, CHROME, .33, seg=14)
        for k in range(9): b.box((s * 4.75, 1.4, 6.5 + k * .5), (.95, .95, .1), STEEL, bevel=.02)
    prof = [(0, 0), (.55, .2), (.75, .9), (.55, 1.7), (0, 1.9)]
    b.prism([(24.6 + y, 1.6 + z) for y, z in prof] + [(24.2, 3.5), (24.2, 1.6)], -4.9, 4.9, CHROME)       # bumper
    rivets(b, (-4.5, 25.2, 2.2), (4.5, 25.2, 2.2), 14, (0, 1, 0), .07, STEEL)
    # hood: long, tapered, louvred
    for s in (-1, 1):
        b.prism([(12.6, 4.2), (24.0, 4.2), (24.0, 6.4), (23.4, 6.85), (12.6, 8.15)], s * 2.75 - .1, s * 2.75 + .1, RED)
        for k in range(12): b.box((s * 2.9, 14 + k * .42, 6.2), (.12, .2, 1.7), DKRED, rot=(0, 0, .5 * s), bevel=.02)
        # fenders: wheel arch lathed as an arc
        n = 14; cy, cz, R0, R1 = 20.4, 1.9, 2.45, 2.75
        for k in range(n):
            a0, a1 = math.pi * k / n * 1.08 - .13, math.pi * (k + 1) / n * 1.08 - .13
            q = lambda r, a, x: (x, cy + r * math.cos(a), cz + r * math.sin(a) * 1.18)
            x0, x1 = s * 2.7, s * 4.95; o = [q(R1, a0, x0), q(R1, a0, x1), q(R1, a1, x1), q(R1, a1, x0)]; i = [q(R0, a0, x0), q(R0, a0, x1), q(R0, a1, x1), q(R0, a1, x0)]
            b.poly(o if s > 0 else o[::-1], RED, True); b.poly(i[::-1] if s > 0 else i, BLK); b.poly([o[1], i[1], i[2], o[2]] if s > 0 else [o[2], i[2], i[1], o[1]], CHROME, True)
        b.lathe([(0, -.9), (.55, -.8), (.8, -.3), (.86, .1), (.86, .35), (.7, .38)], CHROME, (s * 3.8, 23.6, 5.6), axis="Y", seg=20)   # headlight pods
        b.box((s * 3.8, 23.2, 4.7), (.5, .8, 1.2), DKST, bevel=.04)
        b.cyl((s * 4.4, 23, 6.3), (s * 4.4, 23, 6.6), .17, AMBER, seg=10)
    b.poly([(-2.75, 12.6, 8.15), (2.75, 12.6, 8.15), (2.75, 23.4, 6.85), (-2.75, 23.4, 6.85)], RED); b.poly([(-2.75, 23.4, 6.85), (2.75, 23.4, 6.85), (2.75, 24, 6.4), (-2.75, 24, 6.4)], RED)     # low, so the driver sees the road over it
    b.box((0, 18, 7.55), (.35, 10.8, .16), CHROME, rot=(-.12, 0, 0), bevel=.04)
    # grille
    b.box((0, 24.15, 4.95), (5.7, .3, 3.2), CHROME, bevel=.08); b.box((0, 24.32, 4.95), (4.9, .12, 2.6), BLK)
    for k in range(17): b.box((-2.25 + k * .28, 24.42, 4.95), (.09, .16, 2.5), CHROME)
    b.lathe([(0, .16), (.42, .1), (.5, 0)], CHROME, (0, 24.35, 6.35), axis="Y", seg=16)
    # cabin shell with real openings: floor, firewall, side panels round the door glass, roof with sleeper
    b.box((0, 6.7, FLOOR - .12), (9, 12.2, .24), INT, bevel=.03)
    b.box((0, 12.6, 6.25), (9, .3, 3.8), RED, bevel=.05)
    for s in (-1, 1):
        x = s * w
        b.box((x, 6.7, 6.5), (.28, 12.2, 4.2), RED, bevel=.06)                      # lower side
        b.box((x, 3.2, 10.7), (.28, 5.2, 4.3), RED, bevel=.06)                      # sleeper side
        b.box((x, 12.35, 10.4), (.3, .5, 4.7), RED, rot=(.12, 0, 0), bevel=.05); b.box((x, 6.0, 10.6), (.28, .5, 4.2), RED, bevel=.05)
        b.box((x, 9.1, 12.65), (.28, 6.8, .5), RED, bevel=.05)
        b.box((s * 4.68, 9.3, 7.2), (.1, 5.9, .08), CHROME); b.box((s * 4.68, 7.0, 8.1), (.16, .8, .14), CHROME, bevel=.03)   # trim, handle
        b.box((s * 4.66, 6.35, 7.2), (.04, .06, 5.2), BLK); b.box((s * 4.66, 12.2, 7.0), (.04, .06, 4.6), BLK)
        # mirrors
        b.cyl((s * 4.6, 12, 9), (s * 5.9, 12.3, 9), .06, CHROME, seg=6); b.cyl((s * 4.6, 12, 11.8), (s * 5.9, 12.3, 11.8), .06, CHROME, seg=6); b.box((s * 5.9, 12.3, 10.4), (.75, .25, 2.4), CHROME, bevel=.08); b.box((s * 5.9, 12.16, 10.4), (.62, .02, 2.2), srgb("31383d"))
    b.box((0, 12.45, 12.75), (9, .5, .55), RED, bevel=.05); b.box((0, 12.5, 10.4), (.16, .24, 4.6), RED, rot=(.12, 0, 0))
    b.prism([(.6, 12.9), (12.9, 12.9), (11.6, 13.5), (8.5, 15.0), (.6, 15.4)], -4.62, 4.62, RED)
    b.box((0, 13.4, 12.55), (9.3, 1.6, .14), DKRED, rot=(.3, 0, 0), bevel=.03)       # visor
    for k in range(5): b.box((-3.2 + k * 1.6, 11.6, 13.75), (.5, .5, .28), AMBER, bevel=.06)
    for s in (-1, 1): b.cyl((s * 2.4, 8.4, 15.1), (s * 2.4, 11.2, 15.0), .18, CHROME, .42, seg=14)   # horns
    # back wall with a doorway into the trailer, bellows
    for s in (-1, 1): b.box((s * 3.35, .65, 8.8), (2.5, .28, 8.4), RED, bevel=.04)
    b.box((0, .65, 12.3), (4.3, .28, 1.4), RED)
    for k in range(6): 
        for s in (-1, 1): b.box((s * 2.25, .06 + k * .1, 8), (.2 + .1 * (k % 2), .1, 7.2), BLK)
    # interior
    b.box((0, 11.9, 7.2), (8.6, 1.2, 1.5), INT, rot=(-.25, 0, 0), bevel=.12); b.box((-2.2, 11.35, 7.6), (3.0, .1, .9), BLK, rot=(-.35, 0, 0))
    for k, x in enumerate((-3.2, -2.55, -1.9, -1.25)): b.lathe([(0, .02), (.24, .02), (.28, 0)], srgb("d8d2b0"), (x, 11.27, 7.65), axis="Y", seg=14); b.box((x, 11.24, 7.68), (.03, .03, .22), srgb("c03010"), rot=(0, .7 * k - .8, 0))
    b.box((1.1, 11.4, 7.5), (1.3, .5, .55), BLK, bevel=.05); b.box((1.1, 11.13, 7.5), (.9, .04, .16), srgb("ff6a20"))   # CB radio
    b.cyl((.2, 9.6, FLOOR), (.35, 9.9, 7.0), .06, CHROME, seg=8); b.lathe([(0, -.16), (.14, -.08), (.16, .02), (0, .16)], BLK, (.35, 9.9, 7.1), seg=10)
    for x in (-2.2, 2.4):
        b.box((x, 8.2, 5.6), (1.9, 1.9, .5), LEATH, bevel=.15); b.box((x, 7.15, 7.3), (1.9, .5, 3.0), LEATH, rot=(.12, 0, 0), bevel=.15); b.box((x, 7.0, 9.1), (1.1, .4, .7), LEATH, rot=(.12, 0, 0), bevel=.1); b.box((x, 8.2, 5.0), (1.2, 1.2, .8), BLK)
    for s in (-1, 1):   # sleeper bunks leave the aisle clear
        b.box((s * 3.4, 3.4, 5.7), (1.9, 4.6, 1.2), INT, bevel=.05); b.box((s * 3.4, 3.4, 6.45), (1.85, 4.5, .4), srgb("4a4438"), bevel=.12, jitter=.04); b.box((s * 3.4, 1.6, 6.8), (1.4, .8, .35), WHITE, bevel=.12)
    b.collider((0, 6.7, FLOOR - .25), (9, 12.4, .5)); b.collider((0, 12.7, 6.3), (9, .5, 3.8)); b.collider((0, 18.5, 5.8), (5.5, 11.8, 4.0)); b.collider((0, 24.7, 2.6), (9.8, 1, 2))
    for s in (-1, 1):
        b.collider((s * w, 6.7, 9), (.4, 12.4, 9)); b.collider((s * 3.4, .65, 8.8), (2.5, .5, 8.8)); b.collider((s * 3.4, 3.4, 5.6), (1.9, 4.6, 2.0)); b.collider((s * 3.8, 21, 4), (2.3, 6, 4))
    b.collider((0, 12.6, 10.7), (9, .3, 5.0)); b.collider((0, 6.6, 14), (9.2, 12.4, 1.6)); b.collider((0, .65, 12.4), (4.4, .5, 1.6))
    done(b, "truck_cab", 0, True, amt=.8, snow=.75)
    b = Builder(3); G = srgb("8fa3a8")   # glass (separate, transparent material)
    b.poly([(-4.35, 12.35, 8.15), (4.35, 12.35, 8.15), (4.35, 12.62, 12.5), (-4.35, 12.62, 12.5)], G, True)
    for s in (-1, 1): b.poly([(s * 4.5, 6.2, 8.6), (s * 4.5, 12.3, 8.6), (s * 4.5, 12.3, 12.5), (s * 4.5, 6.2, 12.5)], G, True)
    ob = b.build("gl"); paint(ob, None, ao=0); export(ob, "truck_glass")
    b = Builder(4)
    for s in (-1, 1): b.lathe([(0, .5), (.4, .47), (.68, .36), (.7, .3)], GLOW, (s * 3.8, 23.6, 5.6), axis="Y", seg=20)
    ob = b.build("hl"); paint(ob, None, ao=0); export(ob, "truck_lens")
    b = Builder(5)   # steering wheel, pivot at hub, faces -Y tilt applied in game
    n = 28
    for k in range(n):
        a, c = 2 * math.pi * k / n, 2 * math.pi * (k + 1) / n; b.cyl((.95 * math.cos(a), 0, .95 * math.sin(a)), (.95 * math.cos(c), 0, .95 * math.sin(c)), .075, BLK, seg=8, cap=False)
    for a in (math.pi / 2, math.pi * 7 / 6, math.pi * 11 / 6): b.cyl((0, 0, 0), (.92 * math.cos(a), 0, .92 * math.sin(a)), .06, STEEL, seg=6)
    b.lathe([(0, -.14), (.22, -.1), (.26, 0), (.2, .1), (0, .12)], DKST, axis="Y", seg=14); done(b, "truck_wheelhub", ao=.4, amt=.3, dist=.5)

def wheel():
    b = Builder(1); R = 1.9
    TY = srgb("15140f"); T2 = srgb("23211c")
    b.lathe([(1.15, -.62), (1.6, -.68), (1.82, -.6), (1.9, -.45), (1.9, .45), (1.82, .6), (1.6, .68), (1.15, .62)], TY, axis="X", seg=36, smooth=False)
    for k in range(40):
        a = 2 * math.pi * k / 40
        for x, d in ((-.42, .04), (0, 0), (.42, -.04)): b.box((x, R * math.cos(a + d), R * math.sin(a + d)), (.34, .19, .12), T2, rot=(a + d - math.pi / 2, 0, 0))
    b.lathe([(1.15, .62), (1.12, .4), (.95, .28), (.75, .3), (.55, .42), (.3, .46), (.28, .62), (0, .66)], CHROME, axis="X", seg=28); b.lathe([(0, -.6), (.5, -.55), (1.1, -.5), (1.15, -.62)], BLK, axis="X", seg=28)
    for k in range(10): a = 2 * math.pi * k / 10; q = Vector((.36, .72 * math.cos(a), .72 * math.sin(a))); b.cyl(q - Vector((.1, 0, 0)), q + Vector((.12, 0, 0)), .06, DKST, seg=6)
    ob = b.build("w"); paint(ob, lambda p, n, a, c: mix(c, srgb("33281d"), max(0, fbm(p, 1.7)) * .9 + max(0, .7 - a)), ao=.5, dist=.8, rays=10); export(ob, "truck_wheel")

def boxtrailer():
    L, W, H = 40, 10.4, 9.4; z0, z1 = FLOOR, FLOOR + H
    b = Builder(5)      # exterior + structure
    for s in (-1, 1):
        x = s * (W / 2 + .12)
        n = 32
        for k in range(n):      # corrugated steel; gap for the side door on the right (+x), y -20..-24
            y = -(k + .5) * L / n
            if s > 0 and 19.9 < -y < 24.1: 
                b.box((x, y, z1 - .7), (.14, L / n - .05, 1.4), WHITE, jitter=.01); continue
            b.box((x + (s * .05 if k % 2 else 0), y, (z0 + z1) / 2), (.16, L / n + .02, H), WHITE, jitter=.012)
        b.box((x, -L / 2, z0 - .1), (.34, L, .5), DKST, bevel=.05); b.box((x, -L / 2, z1), (.34, L, .4), DKST, bevel=.05)
        for y in (-.1, -L + .1): b.box((x, y, (z0 + z1) / 2), (.42, .4, H + .4), DKST, bevel=.06)
        rivets(b, (x + s * .17, -.5, z1), (x + s * .17, -L + .5, z1), 40, (s, 0, 0)); 
        for k in range(5): b.box((x + s * .18, -3 - k * 8.5, z0 - .1), (.06, .5, .22), AMBER, bevel=.03)
        b.box((s * 1.6, -L / 2, 3.6), (.4, L, 1.0), BLK, bevel=.04)
        b.cyl((s * 4.0, -9.5, 0.6), (s * 4.0, -9.5, 4.2), .22, DKST, seg=8); b.box((s * 4.0, -9.5, .5), (.9, .9, .15), DKST)     # landing gear
        b.box((s * 3.7, -38.6, 2.6), (2.4, .1, 2.6), BLK, jitter=.02)     # mud flaps
        b.box((s * 4.6, -40.1, 4.0), (.9, .16, .5), TAIL, bevel=.05)
    for k in range(n := 20): b.box((0, -(k + .5) * 2, 4.15), (9.6, .3, .35), BLK)
    b.box((0, -40.05, 3.95), (10.8, .25, .8), DKST, bevel=.05)
    b.box((0, -L / 2, z1 + .12), (W + .3, L, .2), srgb("6f6f69"), bevel=.04)
    for k in range(14): b.box((0, -1.5 - k * 2.85, z1 + .26), (W, .16, .1), STEEL)
    for s in (-1, 1): b.box((s * 3.7, .0, (z0 + z1) / 2), (3.0, .22, H), WHITE); b.box((s * 3.95, -L, (z0 + z1) / 2), (2.5, .24, H), WHITE)
    b.box((0, 0, z1 - 1.0), (4.4, .22, 2.0), WHITE); b.box((0, -L, z1 - .7), (5.6, .24, 1.4), WHITE)
    done(b, "trailer_box", 1.8, amt=1.0, snow=1.0)
    c = Builder(6)      # interior: planked floor, ribbed plywood, racks, hung tools
    y = 0.0
    while y > -L:
        w = c.rng.uniform(.55, .8); c.box((0, y - w / 2, z0 - .06), (W, w - .04, .14), WOODF, jitter=.012); y -= w
    for s in (-1, 1):
        x = s * (W / 2 - .02)
        for k in range(20):
            y = -(k + .5) * 2
            if s > 0 and 19.9 < -y < 24.1: c.box((x, y, z1 - .7), (.08, 1.96, 1.4), srgb("7b6143"), jitter=.012); continue
            c.box((x, y, (z0 + z1) / 2), (.08, 1.96, H), srgb("7b6143"), jitter=.012); c.box((x - s * .1, y - 1, (z0 + z1) / 2), (.16, .14, H), DKST)
        c.box((x - s * .14, -10 if s > 0 else -20, z0 + 3.6), (.1, 19 if s > 0 else 39, .3), RUST)
    for k in range(20): c.box((0, -1 - k * 2, z1 - .1), (W, .18, .22), DKST)
    c.box((0, -20, z1 - .02), (W, 40, .05), srgb("55534e"))
    # shelving on the left with junk
    for z in (z0 + 1.6, z0 + 4.0, z0 + 6.2): c.box((-4.35, -31, z), (1.5, 9, .12), WOODF, jitter=.015)
    for yy in (-26.6, -31, -35.4): c.box((-3.65, yy, z0 + 3.3), (.12, .12, 6.6), DKST)
    for i in range(34):
        z = c.rng.choice((z0 + 1.66, z0 + 4.06, z0 + 6.26)); yy = c.rng.uniform(-35, -27); s = c.rng.uniform(.4, .95); q = c.rng.choice((srgb("4b3a26"), srgb("3b4a3c"), srgb("5b5b57"), srgb("6a2f1f"), srgb("2f3b4a")))
        if c.rng.random() < .6: c.box((-4.4 + c.rng.uniform(-.2, .2), yy, z + s / 2), (s, s * c.rng.uniform(.7, 1.3), s), q, rot=(0, 0, c.rng.uniform(-.4, .4)), jitter=.015)
        else: c.cyl((-4.4, yy, z), (-4.4, yy, z + s * 1.1), s * .35, q, seg=10)
    for i in range(3): c.box((4.0, -30 - i * 2.4, z0 + .75), (1.7, 1.7, 1.5), srgb("5d4429"), rot=(0, 0, c.rng.uniform(-.2, .2)), jitter=.03)
    c.box((4.0, -31.2, z0 + 2.1), (1.4, 1.4, 1.2), srgb("4d3a24"), rot=(0, 0, .3), jitter=.03)
    done(c, "trailer_int", 2.6, amt=.7, dist=3)
    k = Builder(7)      # colliders shared by both
    k.collider((0, -20, z0 - .25), (W + .4, 40.4, .5)); k.collider((0, -20, z1 + .1), (W + .4, 40.4, .5)); k.collider((-W / 2 - .1, -20, z0 + H / 2), (.5, 40, H))
    k.collider((W / 2 + .1, -9.95, z0 + H / 2), (.5, 19.9, H)); k.collider((W / 2 + .1, -32.05, z0 + H / 2), (.5, 15.9, H)); k.collider((W / 2 + .1, -22, z1 - .7), (.5, 4.2, 1.4))
    for s in (-1, 1): k.collider((s * 3.7, 0, z0 + H / 2), (3.2, .5, H)); k.collider((s * 3.95, -40, z0 + H / 2), (2.5, .5, H))
    k.collider((0, -40, z1 - .7), (5.6, .5, 1.4)); k.collider((-4.35, -31, z0 + 3.2), (1.5, 9, 6.4)); k.collider((4, -32.4, z0 + 1), (1.8, 6.4, 2.2)); k.collider((0, .3, z1 - 1), (4.4, .5, 2)); k.collider((0, .35, z0 - .25), (4.4, .9, .5))
    json.dump(k.col, open(f"{OUT}/trailer_box.col.json", "w"))
    d = Builder(8)      # rear door leaf (roller style), origin at its centre, 5.4 x 8
    for i in range(8): d.box((0, 0, -3.5 + i * 1.0), (5.5, .18 + .06 * (i % 2), .97), WHITE, jitter=.012, bevel=0)
    for s in (-1, 1): d.box((s * 2.55, .05, 0), (.25, .28, 8), DKST)
    d.box((0, -.18, -2.8), (1.4, .16, .3), STEEL, bevel=.04); done(d, "door_rear", .9, dist=.6)
    d = Builder(9); r = d.rng   # same door, ripped open from outside
    for i in range(8):
        for s in (-1, 1):
            z = -3.5 + i; open_ = 2.1 * math.exp(-((z - .3) / 2.4) ** 2) + r.uniform(-.15, .25); w = 2.7 - open_
            if w > .3:
                x1 = s * (2.7 - w); d.poly([(s * 2.7, .06, z - .48), (x1, .1, z - .42), (x1, .1, z + .4), (s * 2.7, .06, z + .48)], WHITE, True)
                d.poly([(x1, .1, z - .42), (x1 + s * -.35, 1.0 + r.uniform(0, .8), z - .3 + r.uniform(-.2, .2)), (x1 + s * .1, .9 + r.uniform(0, .5), z + .3), (x1, .1, z + .4)], STEEL, True)
    for s in (-1, 1): d.box((s * 2.55, .05, 0), (.25, .28, 8), DKST)
    done(d, "door_broken", .8, dist=.6)
    d = Builder(10); [d.box((0, i * .98 - 1.5, 0), (.16, .95, 8), WHITE, jitter=.01) for i in range(4)]; d.box((.12, 1.4, -.6), (.14, .2, 1.0), DKST, bevel=.03); done(d, "door_side", .9, dist=.6)
    d = Builder(11)     # fold-down steps for the side door: origin at floor edge, going +X and down
    for i in range(4): d.box((.5 + i * .85, 0, -1.05 - i * .95), (.95, 3.4, .14), STEEL, bevel=.03)
    for s in (-1, 1): d.box((1.9, s * 1.7, -2.4), (.12, .14, 5.4), DKST, rot=(0, math.radians(-42), 0))
    done(d, "steps", ao=.4)

def opentrailer():      # flatbed gun deck, y from 0 (hitch) back to -34, attaches behind the box
    L, W = 34, 10.4; z0 = FLOOR; b = Builder(12); y = -2.0
    while y > -L: w = b.rng.uniform(.6, .85); b.box((0, y - w / 2, z0 - .08), (W, w - .05, .18), WOODF, jitter=.02); y -= w
    for s in (-1, 1):
        b.box((s * (W / 2 + .1), -L / 2 - 1, z0 - .25), (.3, L - 2, .6), DKST, bevel=.05); b.box((s * 1.6, -L / 2, 3.5), (.4, L, 1.0), BLK, bevel=.04)
        for k in range(12): b.box((s * (W / 2), -2.6 - k * 2.83, z0 + 1.5), (.18, .18, 3.2), DKST, bevel=.03)
        for z in (z0 + 1.1, z0 + 2.1, z0 + 3.1): b.box((s * (W / 2), -L / 2 - 1, z), (.14, L - 2.4, .2), STEEL if z < 7 else RUST, bevel=.03)
        for k in range(9):      # sandbags at shoulder rests
            b.box((s * (W / 2 - .55), -5 - k * 1.25 - (9 if s > 0 else 14), z0 + .35 + .5 * (k % 2)), (.9, 1.4, .55), srgb("6d6247"), rot=(0, 0, b.rng.uniform(-.15, .15)), bevel=.2)
        b.box((s * 4.6, -L - .1, 4.0), (.9, .16, .5), TAIL, bevel=.05); b.box((s * 3.7, -L + 1.3, 2.6), (2.4, .1, 2.6), BLK)
    b.box((0, -L, z0 - .3), (W + .5, .3, .9), DKST, bevel=.05)
    for z in (z0 + 1.1, z0 + 2.1, z0 + 3.1): b.box((0, -L + .1, z), (W, .16, .2), RUST, bevel=.03)
    for k in range(7): b.box((0, .2 - k * .36, z0 - .06), (4.6, .3, .12), STEEL, bevel=.03)      # gangway
    for s in (-1, 1): b.box((s * 2.3, -.9, z0 + 1.6), (.1, 2.6, .12), RUST)
    done(b, "trailer_open", 2.0, amt=.9, snow=.45)
    k = Builder(1); k.collider((0, -L / 2 - 1, z0 - .25), (W + .4, L - 2, .5)); k.collider((0, -1, z0 - .25), (4.8, 2.4, .5))
    for s in (-1, 1): k.collider((s * (W / 2 + .05), -L / 2 - 1, z0 + 1.7), (.4, L - 2, 3.4)); k.collider((s * 2.4, -.9, z0 + 1.6), (.3, 2.6, 3.4)); k.collider((s * 3.9, -2.1, z0 + 1.6), (2.8, .3, 3.4))
    k.collider((0, -L, z0 + 1.7), (W, .4, 3.4)); json.dump(k.col, open(f"{OUT}/trailer_open.col.json", "w"))

def addons():
    b = Builder(1)      # crafting bench, origin on the floor at its centre, facing +X (player stands at +X)
    b.box((0, 0, 2.7), (2.2, 6.4, .28), srgb("6e4a2a"), jitter=.02); b.box((0, 0, .8), (1.9, 6.0, .14), srgb("5a3c22"), jitter=.02)
    for y in (-2.9, 2.9):
        for x in (-.85, .85): b.box((x, y, 1.3), (.3, .3, 2.6), srgb("5a3c22"), jitter=.01)
    b.box((-1.05, 0, 4.7), (.12, 6.4, 3.4), srgb("4e3a26"), jitter=.02)
    r = b.rng
    for i in range(9):      # tools on the pegboard
        y = -2.7 + i * .66; z = 5.0 + r.uniform(-.3, .3)
        b.box((-.94, y, z), (.08, .1, r.uniform(.8, 1.3)), r.choice((srgb("7a1f16"), srgb("7a5a1c"), BLK)), bevel=.02); b.box((-.92, y, z + .62), (.12, r.uniform(.25, .5), .22), STEEL, bevel=.03)
    b.box((.45, 2.2, 3.05), (.7, .5, .45), DKST, bevel=.05); b.box((.45, 2.2, 3.45), (.9, .3, .4), srgb("26425a"), bevel=.05); b.cyl((.45, 1.6, 3.4), (.45, 1.0, 3.4), .05, CHROME, seg=6)     # vice
    b.cyl((-.2, -2.2, 2.84), (-.2, -2.2, 3.9), .3, srgb("7a2a1a"), seg=12); b.cyl((.1, -1.5, 2.84), (.1, -1.5, 3.5), .2, srgb("37492f"), seg=12)
    for i in range(10): b.box((r.uniform(-.7, .8), r.uniform(-1.1, .8), 2.92), (r.uniform(.15, .6), r.uniform(.1, .35), .1), r.choice((STEEL, RUST, DKST)), rot=(0, 0, r.uniform(0, 3)), bevel=.02)
    b.box((.2, -.2, 2.87), (1.2, 1.6, .02), srgb("20344a"), rot=(0, 0, .2)); 
    for i in range(8): b.box((r.uniform(-.7, .7), r.uniform(-2.5, 2.5), 1.05), (.5, .5, .4), r.choice((RUST, STEEL, srgb("4b3a26"))), rot=(0, 0, r.uniform(0, 3)), jitter=.03)
    done(b, "bench", 1.4, ao=.7, amt=.6, dist=1.2)
    b = Builder(2)      # hanging work lamp, pivot at the hook
    b.cyl((0, 0, 0), (0, 0, -1.2), .03, BLK, seg=5); b.lathe([(.08, -1.15), (.16, -1.3), (.6, -1.65), (.62, -1.72), (.55, -1.68), (.1, -1.32)], srgb("3c4a34"), seg=18); b.lathe([(0, -1.4), (.13, -1.5), (.17, -1.68), (.1, -1.82), (0, -1.86)], GLOW, seg=12); done(b, "lamp", ao=.2, amt=.4, dist=.5)
    b = Builder(3)      # roof light bar: 6 lamps
    b.box((0, 0, 0), (8, .35, .3), BLK, bevel=.05)
    for i in range(6): b.lathe([(.12, -.45), (.42, -.2), (.52, .2), (.52, .32), (.45, .32)], DKST, (-3.35 + i * 1.34, .1, .55), axis="Y", seg=16)
    for s in (-1, 1): b.box((s * 3.6, 0, -.4), (.2, .2, .6), BLK)
    done(b, "lightbar", ao=.5, amt=.4, dist=.6)
    b = Builder(4); [b.lathe([(0, .36), (.3, .33), (.46, .25)], GLOW, (-3.35 + i * 1.34, .1, .55), axis="Y", seg=16) for i in range(6)]; ob = b.build("x"); paint(ob, None, ao=0); export(ob, "lightbar_lens")
    b = Builder(5)      # flood lamp on a bracket, shines +Y
    b.box((0, -.25, 0), (1.5, .5, 1.0), DKST, bevel=.08); b.box((0, .02, 0), (1.35, .06, .85), BLK); b.box((0, -.4, -.75), (.3, .2, .8), BLK, bevel=.03); done(b, "flood", ao=.4, amt=.6, dist=.6)
    b = Builder(6); b.box((0, .07, 0), (1.25, .05, .75), GLOW); ob = b.build("x"); paint(ob, None, ao=0); export(ob, "flood_lens")
    b = Builder(7)      # armour: welded plate + spikes for the rear, 6 x 8.4
    for i in range(3):
        for j in range(3): b.box((-1.95 + i * 1.95, .05 * ((i + j) % 2), -2.7 + j * 2.7), (2.02, .22, 2.78), mix(STEEL, RUST, b.rng.random() * .7), rot=(0, b.rng.uniform(-.04, .04), 0), bevel=.03, jitter=0)
    for i in range(16): b.cyl((b.rng.uniform(-2.6, 2.6), -.1, b.rng.uniform(-3.8, 3.8)), (b.rng.uniform(-2.6, 2.6) * 0 + b.v[-1].x, -1.1, b.v[-1].z), .13, DKST, .01, 6)
    done(b, "armor", .9, ao=.5, dist=.8)
    b = Builder(8)      # front ram bar
    for z in (0, 1.1, 2.2): b.cyl((-4.6, 0, z), (4.6, 0, z), .2, DKST, seg=10)
    for x in (-4.2, -1.8, 1.8, 4.2): b.box((x, -.1, 1.1), (.3, .4, 3.0), DKST, bevel=.05)
    for i in range(9): x = -4 + i; b.cyl((x, .1, .2 + (i % 2) * 1.6), (x, 1.5, .2 + (i % 2) * 1.6), .16, RUST, .01, 6)
    done(b, "rambar", 1.0, ao=.5, dist=.8)
    b = Builder(9)      # mounted gun: base (floor origin) and swivelling gun (pivot origin)
    b.cyl((0, 0, 0), (0, 0, .15), 1.0, DKST, seg=20); b.cyl((0, 0, .1), (0, 0, 3.3), .2, BLK, .15, seg=12)
    for a in range(3): t = a * 2.094; b.cyl((0, 0, 1.6), (math.cos(t) * .85, math.sin(t) * .85, .1), .07, DKST, seg=6)
    done(b, "turret_base", ao=.5, dist=.8, amt=.6)
    b = Builder(10)
    b.box((0, .1, 0), (.55, 2.2, .65), DKST, bevel=.06); b.cyl((0, 1.1, .06), (0, 4.6, .06), .11, BLK, seg=10)
    for k in range(9): b.cyl((0, 1.3 + k * .24, .06), (0, 1.42 + k * .24, .06), .2, DKST, seg=10)
    b.cyl((0, 4.4, .06), (0, 4.85, .06), .17, BLK, seg=10); b.box((-.65, .3, -.1), (.75, .9, .8), srgb("3f4a2d"), bevel=.05); b.box((0, -1.3, .1), (.2, .6, .2), BLK)
    for s in (-1, 1): b.cyl((s * .28, -1.5, .1), (s * .28, -1.5, .6), .06, BLK, seg=8); b.box((s * 1.0, 1.2, .3), (1.3, .1, 1.9), mix(STEEL, RUST, .5), rot=(0, 0, -s * .15), bevel=.02)
    b.box((0, -1.5, .1), (.6, .1, .1), BLK); b.box((0, 3.9, .3), (.04, .04, .3), BLK); done(b, "turret_gun", ao=.5, dist=.6, amt=.5)

if __name__ == "__main__":
    for part in sys.argv[1:] or ["cab", "wheel", "boxtrailer", "opentrailer", "addons"]: reset(); globals()[part]()
