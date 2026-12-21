from kit import *
import sys
# ---------------------------------------------------------------- eyeball horror: 3 looks
LOOKS = {  # hide, belly, iris, stalks
    "a": dict(hide="5b5638", belly="a99a62", iris="6f93c4", gum="7a3a3c", tint="6d5f86", n=10, seed=4),
    "b": dict(hide="5a3330", belly="a87561", iris="c9a227", gum="5e1f22", tint="7c3b52", n=8, seed=9),
    "c": dict(hide="2f4640", belly="8a9a7c", iris="9fd08a", gum="5a3a46", tint="3f5b78", n=12, seed=21),
}
def eyeball(k, L):
    H, B, I, G, T = (srgb(L[x]) for x in ("hide", "belly", "iris", "gum", "tint")); rng = random.Random(L["seed"])
    INK = srgb("14100c")
    # stalk directions on the upper half
    st = []
    for i in range(L["n"]):
        a = 2 * math.pi * (i + rng.uniform(-.25, .25)) / L["n"]; e = rng.uniform(.25, 1.15)
        st.append(Vector((math.cos(a) * math.cos(e), -abs(math.sin(a)) * math.cos(e) * .9 + .1, math.sin(e))).normalized())
    def body(bm):
        ball(bm, (0, 0, 0), (1.5, 1.4, 1.42), u=32, v=20)
        ring = [((1.02 * math.cos(t), 1.12 + .1 * abs(math.sin(t)), .42 + .86 * math.sin(t)), .2) for t in [2 * math.pi * j / 20 for j in range(21)]]
        tube(bm, ring, 10)                                                    # eyelid roll
        for z, w, r in ((-.38, 1.12, .17), (-1.02, .98, .2)):                 # lips
            tube(bm, smooth_curve([((-w, .75, z + .12), r * .8), ((-w * .55, 1.22, z + .02 * (z > -.5)), r), ((0, 1.36, z - (.05 if z < -.5 else -.06)), r), ((w * .55, 1.22, z), r), ((w, .75, z + .12), r * .8)]), 10)
        for s in (-1, 1): ball(bm, (s * .52, 1.28, -.14), (.17, .14, .12))     # nostrils
        for d in st: tube(bm, [(d * 1.2, .42), (d * 1.75, .27), (d * 2.0, .2)], 10)
    ob = sculpt(body, .055, 4, 60000, None); me = ob.data
    for v in me.vertices:
        p = v.co; d = math.hypot(p.x / .95, (p.z - .42) / .8)
        if p.y > .3 and d < 1: v.co.y -= .75 * (1 - d ** 4)                                # socket
        m = math.hypot(p.x / 1.0, (p.z + .7) / .25)
        if p.y > .3 and m < 1: v.co.y -= .8 * (1 - m ** 3)                                 # mouth cavity
    me.update()
    for v in me.vertices:
        p = v.co; front = p.y > .9
        sc = (noise.cell(p * 5.2) * .5 + ridged(p, (3.2, 3.2, 3.2), 2)) if not front else ridged(p, (4, 2, 4), 2) * .5
        v.co += v.normal * ((sc - .4) * .075)
    me.update(); d = ob.modifiers.new("d", "DECIMATE"); d.ratio = 9000 / (2 * len(me.polygons)); apply_mods(ob); ob.data.shade_smooth()
    def col(p, n, ao, b):
        c = mix(H, B, .5 * n.y + fbm(p, 1.1) * .8 + (.25 if p.z < 0 else 0)); c = mix(c, T, max(0, fbm(p + Vector((9, 0, 0)), .9)) * 1.1)
        c = mix(c, INK, max(0, ridged(p, (5, 5, 5), 2) - .62) * 2.2 + max(0, .6 - ao) * 1.4)
        d = math.hypot(p.x / 1.05, (p.z - .42) / .92)
        if p.y > .6 and .82 < d < 1.12: c = mix(c, G, 1 - abs(d - .97) * 6)
        m = math.hypot(p.x / 1.05, (p.z + .7) / .32)
        if p.y > .2 and m < 1.05: c = mix(c, mix(G, INK, 1.2 - p.y), 1.6 - m * 1.2)
        return c
    paint(ob, col, ao=.85, dist=1.2, rays=18)
    b = Builder(L["seed"]); r = b.rng
    export(ob, f"eye_body_{k}")
    for up in (True, False):                                                  # needle teeth
        for i in range(34):
            a = (i / 33 - .5) * 1.75; x = 1.12 * math.sin(a); y = .42 + .82 * math.cos(a); ln = r.uniform(.16, .36); z = -.42 + .1 * abs(a) if up else -.98 + .1 * abs(a)
            b.cyl((x, y, z), (x + r.uniform(-.04, .04), y + r.uniform(-.06, .06), z + (-ln if up else ln)), .055, mix(srgb("cfc49a"), srgb("6b5a3a"), r.random()), .005, 5)
    for i in range(16):                                                       # hanging slime strands
        a = r.uniform(0, 6.28); q = Vector((math.cos(a) * r.uniform(.1, 1.0), math.sin(a) * r.uniform(.1, 1.0), -1.15)); b.cyl(q, q + Vector((0, 0, -r.uniform(.3, 1.3))), .07, mix(T, INK, .5), .006, 5)
    ob = b.build("teeth"); paint(ob, None, ao=.35); export(ob, f"eye_teeth_{k}")
    # big wet eye, pivot at its centre so it can track players
    b = Builder(1); R = .93; W = srgb("e9dfc4")
    rows = [math.radians(x) for x in (0, 8, 15, 19, 24, 29, 32, 35, 45, 60, 80, 105, 140, 180)]
    pr = [(R * math.sin(t), R * math.cos(t)) for t in rows]; b.lathe([(x, y) for x, y in pr][::-1], W, axis="Y", seg=40)
    ob = b.build("e"); 
    def iris(p, n, ao, c0):
        th = math.degrees(math.acos(max(-1, min(1, p.normalized().y)))); a = math.atan2(p.z, p.x)
        if th < 16: return srgb("050505")
        if th < 33: return mix(mix(srgb("0b1626"), I, .35 + .65 * (.5 + .5 * math.sin(a * 23 + math.sin(a * 7) * 2))), INK, max(0, (th - 28) / 6))
        v = max(0, ridged(Vector((math.cos(a) * 2, math.sin(a) * 2, th * .05)), (2.4, 2.4, 2.4)) - .5) * 2.4
        return mix(mix(W, srgb("d9a07f"), (th - 35) / 90), srgb("8e2a22"), v * min(1, (th - 34) / 25))
    paint(ob, iris, ao=0); export(ob, f"eye_big_{k}")
    if k == "a":
        def stalk(bm): tube(bm, smooth_curve([((0, 0, 0), .2), ((.08, 0, .5), .15), ((-.03, 0, 1.0), .12), ((0, 0, 1.25), .14)]), 10)
    return [[round(x, 3) for x in (d * 1.85).to_tuple()] + [round(x, 3) for x in d.to_tuple()] for d in st]
def stalks():   # one stalk segment (hangs along +Z), one tip eye; chained by code so stalks writhe
    for k, L in LOOKS.items():
        H, B, T = srgb(L["hide"]), srgb(L["belly"]), srgb(L["tint"])
        def seg(bm): tube(bm, [((0, 0, -.05), .2), ((0, 0, .2), .18), ((0, 0, .45), .165), ((0, 0, .7), .15)], 12)
        ob = sculpt(seg, .04, 2, 260, lambda p, n: math.sin(p.z * 26) * .012 + fbm(p, 4) * .02); paint(ob, lambda p, n, a, b: mix(mix(B, T, .5 + fbm(p, 2) * 1.3), srgb("14100c"), max(0, ridged(p, (8, 8, 3), 2) - .55) * 1.6), ao=.3); export(ob, f"eye_stalk_{k}")
        b = Builder(1); R = .27; rows = [math.radians(x) for x in (0, 14, 24, 30, 45, 70, 100, 140, 180)]
        b.lathe([(R * math.sin(t), R * math.cos(t)) for t in rows][::-1], srgb("ded3b5"), axis="Y", seg=16); ob = b.build("t"); I = srgb(L["iris"])
        def f(p, n, a, c):
            th = math.degrees(math.acos(max(-1, min(1, p.normalized().y)))); return srgb("050505") if th < 16 else mix(I, srgb("0b1626"), .25) if th < 27 else mix(c, srgb("a5523f"), (th - 60) / 120)
        paint(ob, f, ao=0); export(ob, f"eye_tip_{k}")
# ---------------------------------------------------------------- crawler: small hairless thing with too many joints
def crawler():
    A, P, D = srgb("4c4640"), srgb("8f8272"), srgb("15100d")
    sk = lambda p, n, ao, b: mix(mix(A, P, -.1 + (ridged(p, (4, 4, 4)) - .35) * 1.8 + fbm(p, 1.3) * .5), D, max(0, .7 - ao) * 1.7 + max(0, fbm(p, 3.1)) * .7)
    def body(bm):
        tube(bm, smooth_curve([((0, -1.15, .0), (.3, .26)), ((0, -.6, .28), (.42, .34)), ((0, .1, .42), (.52, .42)), ((0, .7, .3), (.5, .42)), ((0, 1.05, .15), (.28, .26))]), 14)
        for k in range(9): ball(bm, (0, -1.0 + k * .23, .36 + .36 * math.sin(math.pi * (k + 1.5) / 11)), (.06, .09, .2))
        for s in (-1, 1): ball(bm, (s * .45, .65, .25), .24); ball(bm, (s * .3, -.95, .05), .22)
    fin = lambda ob, n, f=sk, **k: (paint(ob, f, ao=.8, dist=.7, rays=16), export(ob, n, **k))
    fin(sculpt(body, .045, 3, 2600, lambda p, n: (ridged(p, (3, 7, 3), 2) - .45) * .07), "cr_body")
    def head(bm):   # splits open sideways: origin at neck
        ball(bm, (0, .42, .08), (.42, .52, .38)); ball(bm, (0, .85, -.05), (.3, .3, .24)); tube(bm, [((0, -.2, .02), .22), ((0, .3, .05), .26)], 10)
    ob = sculpt(head, .035, 2, 20000, lambda p, n: (ridged(p, (5, 5, 5), 2) - .45) * .05)
    for v in ob.data.vertices:
        m = math.hypot(v.co.x / .3, (v.co.z + .08) / .2)
        if v.co.y > .7 and m < 1: v.co.y -= .4 * (1 - m * m)
    ob.data.update(); d = ob.modifiers.new("d", "DECIMATE"); d.ratio = 2000 / (2 * len(ob.data.polygons)); apply_mods(ob); ob.data.shade_smooth()
    fin(ob, "cr_head", lambda p, n, ao, b: mix(sk(p, n, ao, b), srgb("3b0b0b"), max(0, 1.3 - math.hypot(p.x / .36, (p.z + .08) / .27)) * (p.y > .5)))
    b = Builder(8)
    for i in range(22):
        a = 2 * math.pi * i / 22; b.cyl((.26 * math.cos(a), .98, -.08 + .17 * math.sin(a)), (.1 * math.cos(a), 1.1 + b.rng.uniform(0, .08), -.08 + .06 * math.sin(a)), .035, srgb("cbbf98"), .004, 5)
    ob = b.build("ct"); paint(ob, None, ao=.2); export(ob, "cr_teeth")
    b = Builder(8)
    for s in (-1, 1):
        for q, r in (((s * .2, .74, .3), .065), ((s * .33, .6, .26), .045), ((s * .1, .86, .24), .035)): b.lathe([(0, -r), (r, 0), (0, r)], srgb("ffd27a"), q, seg=8)
    ob = b.build("ce"); paint(ob, None, ao=0); export(ob, "cr_eyes")
    def up(bm): tube(bm, [((0, 0, .05), .17), ((0, .03, -.4), .12), ((0, 0, -.85), .13)], 10)
    fin(sculpt(up, .035, 2, 320, sin := (lambda p, n: (ridged(p, (7, 7, 2), 2) - .45) * .04)), "cr_legup")
    def lo(bm):
        tube(bm, [((0, 0, .03), .13), ((0, .02, -.5), .08), ((0, 0, -1.0), .07)], 10)
        for x in (-.13, 0, .13): tube(bm, [((x * .4, 0, -.95), .05), ((x, .12, -1.08), .04), ((x * 1.3, .32, -1.18), .008)], 6)
    fin(sculpt(lo, .028, 1, 520, sin), "cr_leglo", lambda p, n, ao, b: mix(sk(p, n, ao, b), D, (-.85 - p.z) * 4))
# ---------------------------------------------------------------- kill scene: spine that comes out under the head, neck stump
def gore():
    BONE, RED, DK = srgb("cbb48e"), srgb("6e100c"), srgb("2a0504")
    gc = lambda p, n, ao, b: mix(mix(BONE, RED, .35 + fbm(p, 2.2) * 1.3 + (1 - ao) * .8), DK, max(0, .55 - ao) * 1.5)
    def vert(bm):   # one vertebra; code strings 14 of them on a swinging chain
        ball(bm, (0, .03, 0), (.16, .13, .085)); tube(bm, [((0, -.08, 0), .06), ((0, -.27, -.06), .035)], 8)
        for s in (-1, 1): tube(bm, [((s * .1, -.05, 0), .05), ((s * .27, -.09, .02), .03)], 8)
        tube(bm, [((0, -.02, -.12), .05), ((0, -.02, .12), .05)], 8)
    ob = sculpt(vert, .02, 1, 420, lambda p, n: fbm(p, 6) * .015); paint(ob, gc, ao=.6, dist=.2); export(ob, "gore_vertebra")
    def stump(bm):
        ball(bm, (0, 0, 0), (.42, .38, .13)); r = random.Random(3)
        for i in range(16): a = i * .39; q = Vector((math.cos(a) * .34, math.sin(a) * .31, .02)); tube(bm, [(q * .8, .07), (q * 1.02 + Vector((0, 0, r.uniform(.08, .28))), .015)], 6)
        tube(bm, [((0, -.05, -.1), .1), ((0, -.05, .18), .08)], 8)
    ob = sculpt(stump, .025, 1, 1100, lambda p, n: fbm(p, 5) * .03); paint(ob, lambda p, n, ao, b: mix(gc(p, n, ao, b), RED, .55), ao=.6, dist=.2); export(ob, "gore_stump")
for part in sys.argv[1:] or ["eyes", "rest"]:
    reset()
    if part.startswith("eye:"):
        k = part[4:]; import json; json.dump(eyeball(k, LOOKS[k]), open(f"{OUT}/eye_{k}.stalks.json", "w"))
    elif part == "eyes":
        import json
        for k in LOOKS: json.dump(eyeball(k, LOOKS[k]), open(f"{OUT}/eye_{k}.stalks.json", "w"))
        stalks()
    else: globals()[part]() if part != "rest" else (crawler(), gore())
