from kit import *
SKIN = srgb("6f5444"); PALE = srgb("c9ae97"); DARK = srgb("2b1a14"); BLOOD = srgb("4a100c"); CLAW = srgb("120d0b"); HAIR = srgb("0b0908"); CLOTH = srgb("2a1d15")

def skin(streak=(3, 3, .5), blood=0.0, claw_below=None, dark=0.0):
    def f(p, n, ao, b):
        s = ridged(p, streak, 3); m = fbm(p, .55); k = fbm(p, 2.7)
        c = mix(SKIN, PALE, -.02 + (s - .3) * 2.0 + m * .45 + n.z * .12)
        c = mix(c, DARK, max(0, .68 - ao) * 1.9 + max(0, k + .05) * .8 + dark)
        if blood: c = mix(c, BLOOD, max(0, fbm(p, .8) + blood) * .8)
        if claw_below is not None: c = mix(c, CLAW, (claw_below - p.z) * 3)
        return c
    return f

def sinew(amt=.05, sc=(4, 4, .5)):
    return lambda p, n: (ridged(p, sc, 3) - .45) * amt * 3.6 + fbm(p, 1.6) * amt * .7

def fin(ob, name, fn, mirror=True, **k):
    paint(ob, fn, ao=.8, rays=20, dist=1.6); export(ob, name + ("_L" if mirror else ""), **k)
    if mirror: export(ob, name + "_R", mirror=True, **k)

def limbs():
    # every limb hangs straight down from its joint at the origin
    def upper(bm):
        tube(bm, smooth_curve([((0, 0, .35), .55), ((0, .02, -.5), (.62, .7)), ((.02, .1, -1.7), (.42, .52)), ((0, .05, -3), (.3, .36)), ((0, 0, -4.3), (.33, .38)), ((0, 0, -5.2), .4)]), 14)
        tube(bm, smooth_curve([((.2, .25, .1), .22), ((.3, .4, -1.3), .26), ((.15, .3, -2.9), .13), ((0, .1, -4.6), .1)]), 8)       # biceps cord
        tube(bm, smooth_curve([((-.1, -.35, 0), .2), ((-.1, -.42, -1.6), .22), ((0, -.3, -3.4), .12), ((0, -.25, -5.0), .2)]), 8)    # triceps
        ball(bm, (0, -.2, -5.2), (.36, .42, .42))
    fin(sculpt(upper, .07, 4, 1300, sinew(.06)), "sw_armup", skin())
    def lower(bm):
        tube(bm, smooth_curve([((0, 0, .15), .4), ((.05, .1, -.9), (.44, .5)), ((.04, .05, -2.4), (.31, .34)), ((0, 0, -4.2), (.22, .25)), ((0, 0, -5.4), (.3, .24))]), 14)
        tube(bm, smooth_curve([((.25, .1, -.3), .16), ((.3, .12, -1.8), .15), ((.12, .08, -4.4), .09)]), 8)
        tube(bm, smooth_curve([((-.22, -.1, -.2), .17), ((-.24, -.12, -2.2), .12), ((-.14, 0, -4.9), .09)]), 8)
    fin(sculpt(lower, .065, 4, 1200, sinew(.06)), "sw_armlo", skin(blood=-.15))
    # hands: long knuckled fingers with black claws
    def hand(grip):
        def b(bm):
            ball(bm, (0, 0, -.1), (.36, .3, .4)); ball(bm, (0, .02, -.85), (.62, .27, .8))
            for i, x in enumerate((-.5, -.17, .17, .5)):
                L = (1.0, 1.15, 1.1, .92)[i]; base = Vector((x, .02, -1.35)); sp = x * .35
                tube(bm, [((x * .5, -.12, -.3), .1), ((x, -.14, -1.4), .11)], 6)
                if grip:
                    a = base + Vector((sp * .4, .55 * L, -.75 * L)); c = a + Vector((0, 1.15 * L, -.1)); d = c + Vector((0, .45, .9 * L)); e = d + Vector((0, -.35, .75))
                else:
                    a = base + Vector((sp * .5, .22, -.95 * L)); c = a + Vector((sp * .3, .1, -.85 * L)); d = c + Vector((sp * .1, .16, -.6 * L)); e = d + Vector((0, .22, -.85))
                tube(bm, [(base, .19), (base.lerp(a, .5), .13), (a, .18)], 8); tube(bm, [(a, .18), (a.lerp(c, .5), .115), (c, .15)], 8)
                tube(bm, [(c, .15), (d, .12)], 8); tube(bm, [(d, .13), (d.lerp(e, .5), .1), (e, .02)], 7)
            s = 1; t0 = Vector((.55, .1, -.5))
            pts = [t0, t0 + Vector((.55, .3, -.55)), t0 + Vector((.6, .75, -1.15)), t0 + Vector((.35, 1.2, -1.75))]
            tube(bm, [(pts[0], .24), (pts[1], .18), (pts[2], .13), (pts[3], .02)], 8)
        return b
    tipcol = lambda p, n, ao, b: mix(skin(blood=.05)(p, n, ao, b), CLAW, (-3.75 - p.z) * 4 if p.y < .9 else 0)
    fin(sculpt(hand(False), .05, 2, 2200, sinew(.03, (5, 5, 1))), "sw_hand", tipcol)
    gripcol = lambda p, n, ao, b: mix(skin(blood=.05)(p, n, ao, b), CLAW, (p.y - 1.75) * 3 if p.z > -2.1 else 0)
    fin(sculpt(hand(True), .05, 2, 2200, sinew(.03, (5, 5, 1))), "sw_grip", gripcol)
    def thigh(bm):
        tube(bm, smooth_curve([((0, 0, .5), (.75, .8)), ((.05, .1, -.6), (.85, 1.05)), ((.03, .12, -2.4), (.6, .75)), ((0, .05, -4.4), (.42, .48)), ((0, 0, -5.8), (.45, .5))]), 14)
        tube(bm, smooth_curve([((.3, .5, 0), .3), ((.35, .65, -2), .28), ((.1, .35, -4.8), .14)]), 8)
        tube(bm, smooth_curve([((-.05, -.6, -.2), .3), ((0, -.62, -2.2), .24), ((0, -.35, -5.2), .12)]), 8)
        ball(bm, (0, .28, -5.75), (.4, .38, .5))
    fin(sculpt(thigh, .08, 4, 1500, sinew(.07)), "sw_thigh", skin())
    def shin(bm):
        tube(bm, smooth_curve([((0, 0, .2), .46), ((0, -.15, -.9), (.45, .6)), ((0, -.1, -2.3), (.3, .38)), ((0, 0, -3.7), (.22, .27)), ((0, -.05, -4.4), (.3, .42))]), 14)
        ball(bm, (0, -.28, -4.45), (.26, .36, .32)); tube(bm, [((0, -.5, -1.3), .16), ((0, -.42, -4.3), .1)], 8)
    fin(sculpt(shin, .065, 4, 1100, sinew(.06)), "sw_shin", skin(blood=-.2))
    def foot(bm):  # long metatarsal down to splayed clawed toes at z=-4.1
        tube(bm, smooth_curve([((0, 0, .15), .36), ((0, .08, -1.6), (.27, .24)), ((0, .25, -3.0), (.4, .27)), ((0, .6, -3.7), (.62, .3))]), 12)
        for i, x in enumerate((-.62, -.22, .2, .62)):
            a = Vector((x * .7, .6, -3.6)); b = Vector((x * 1.25, 1.45, -3.62)); c = Vector((x * 1.45, 2.1, -3.92)); d = Vector((x * 1.5, 2.75, -4.12))
            tube(bm, [((x * .3, .1, -1.2), .08), (a, .16)], 6); tube(bm, [(a, .22), (a.lerp(b, .5), .16), (b, .21), (c, .15)], 8); tube(bm, [(c, .16), (c.lerp(d, .5) + Vector((0, 0, .06)), .12), (d, .02)], 7)
        tube(bm, [((0, .3, -3.5), .24), ((0, -.35, -3.85), .17), ((0, -.7, -4.1), .02)], 8)
    fin(sculpt(foot, .055, 3, 1800, sinew(.04)), "sw_foot", lambda p, n, ao, b: mix(skin(dark=.12)(p, n, ao, b), CLAW, (p.y - 2.1) * 4))

def torso():
    # pelvis: origin at the hip centre. chest: origin at the waist; both in rest orientation (spine arches forward/up)
    def pelvis(bm):
        ball(bm, (0, -.1, .1), (1.35, .95, .85)); ball(bm, (.95, .1, .35), (.42, .6, .75)); ball(bm, (-.95, .1, .35), (.42, .6, .75))
        tube(bm, smooth_curve([((0, -.2, .2), (1.0, .8)), ((0, .7, 1.4), (.72, .62)), ((0, 1.5, 2.3), (.75, .62))]), 14)
        for k in range(6):
            t = k / 5; ball(bm, (0, -.86 + 1.75 * t, .62 + 2.05 * t), (.13, .24, .24))
    ob = sculpt(pelvis, .08, 4, 2200, sinew(.06, (2.5, 2.5, 2.5)))
    fin(ob, "sw_pelvis", skin((2, 2, 2), blood=-.1), mirror=False)
    # rib cage: hollow belly, every rib a raised tube, protruding vertebrae
    axis = [Vector(p) for p in ((0, 0, 0), (0, .9, .95), (0, 2.0, 1.45), (0, 3.2, 1.35), (0, 4.2, .7))]
    def chest(bm):
        tube(bm, smooth_curve([(axis[0], (.7, .62)), (axis[1], (1.05, .85)), (axis[2] - Vector((0, 0, .15)), (1.4, 1.15)), (axis[3] - Vector((0, 0, .2)), (1.45, 1.1)), (axis[4], (.95, .75))]), 18)
        ball(bm, (1.35, 3.3, .75), (.72, .8, .75)); ball(bm, (-1.35, 3.3, .75), (.72, .8, .75))
        for s in (-1, 1):
            tube(bm, smooth_curve([((s * .25, 3.9, 1.6), .16), ((s * 1.0, 4.1, 1.25), .17), ((s * 1.75, 3.6, .95), .18)]), 8)  # collar bone
            tube(bm, smooth_curve([((s * .45, 2.0, 2.45), .22), ((s * 1.15, 2.6, 2.15), .26), ((s * 1.55, 3.3, 1.35), .24)]), 8)  # shoulder blade
        for k in range(11):
            t = k / 10; i = min(int(t * 4), 3); q = axis[i].lerp(axis[i + 1], t * 4 - i)
            up = Vector((0, -.55 + 1.05 * t, .85)).normalized(); ball(bm, q + up * (.78 + .45 * math.sin(math.pi * min(1, t * 1.1))), (.13, .2, .3), Euler((-.5 + t, 0, 0)))
    ob = sculpt(chest, .085, 5, 9000, None)
    me = ob.data; me.update(); nn = [v.normal.copy() for v in me.vertices]
    for v, n in zip(me.vertices, nn):   # carve ribs along the axis
        y = v.co.y - abs(v.co.x) * .45 - (v.co.z - 1) * -.25
        side = max(0, 1 - abs(n.y) * 1.2); w = max(0, 1 - abs((v.co.y - 2.0) / 2.1) ** 4) * side
        r = math.sin(y * 2 * math.pi / .46)
        v.co += n * (r * .15 * w - .1 * w + (ridged(v.co, (2, 5, 2)) - .45) * .05)
    d = ob.modifiers.new("d", "DECIMATE"); d.ratio = 7000 / (len(me.polygons) * 1.0); apply_mods(ob); ob.data.shade_smooth()
    def ribs(p, n, ao, b):
        c = skin((1.5, 4, 1.5), blood=-.1)(p, n, ao, b); y = p.y - abs(p.x) * .45 + (p.z - 1) * .25
        w = max(0, 1 - abs(n.y) * 1.2) * max(0, 1 - abs((p.y - 2.0) / 2.1) ** 4)
        return mix(c, DARK, w * max(0, .25 - math.sin(y * 2 * math.pi / .46)) * .75)
    fin(ob, "sw_chest", ribs, mirror=False)
    # loincloth: ragged leather and hanging strands
    b = Builder(3); r = b.rng
    for fr in (1, -1):
        n = 11
        for i in range(n):
            x0 = -.95 + 1.9 * i / n; w = 1.9 / n * 1.15; L = r.uniform(2.2, 5.2) * (1 if fr == 1 else .75); pts = []
            for k in range(7):
                t = k / 6; pts.append((x0 + r.uniform(-.05, .05) + .15 * math.sin(t * 5 + i), fr * (.95 + .1 * math.sin(i * 1.7) - .25 * t) + r.uniform(-.06, .06), .15 - L * t, w * (1 - .75 * t ** 1.5)))
            for a, c in zip(pts, pts[1:]):
                b.poly([(a[0], a[1], a[2]), (a[0] + a[3], a[1] + .03, a[2]), (c[0] + c[3], c[1] + .03, c[2]), (c[0], c[1], c[2])], CLOTH, True)
    for i in range(20):
        a = 2 * math.pi * i / 20; c = 2 * math.pi * (i + 1.2) / 20
        b.cyl((1.38 * math.cos(a), 1.0 * math.sin(a), .25 + .08 * math.sin(i * 2)), (1.38 * math.cos(c), 1.0 * math.sin(c), .25 + .08 * math.sin(i * 2 + 2)), .12, CLOTH, seg=6)
    ob = b.build("cloth"); paint(ob, lambda p, n, ao, c: mix(c, DARK, max(0, fbm(p, 1.5)) + (-p.z) * .1), ao=.6); export(ob, "sw_cloth")

def head():
    def neck(bm):
        tube(bm, smooth_curve([((0, -.35, .05), (.7, .62)), ((0, .7, -.05), (.46, .46)), ((0, 1.7, -.35), (.42, .42)), ((0, 2.3, -.6), (.5, .5))]), 14)
        for s in (-1, 1): tube(bm, smooth_curve([((s * .4, 0, -.3), .16), ((s * .34, 1.2, -.5), .14), ((s * .3, 2.2, -.8), .14)]), 8)
        for k in range(5): ball(bm, (0, -.1 + k * .5, .55 - k * .13), (.12, .17, .22))
    fin(sculpt(neck, .07, 4, 1300, sinew(.06, (4, .6, 4))), "sw_neck", skin((3, .5, 3), blood=.05), mirror=False)
    # skull: origin at skull base, face looks along +Y. gaunt, sunken eyes, long upper jaw.
    def skull(bm):
        ball(bm, (0, .55, .55), (.88, 1.0, .95), u=24, v=16); ball(bm, (0, 1.05, .0), (.66, .62, .8), u=20, v=14)
        tube(bm, smooth_curve([((-.62, 1.28, .36), .13), ((-.28, 1.52, .46), .16), ((0, 1.56, .36), .13), ((.28, 1.52, .46), .16), ((.62, 1.28, .36), .13)]), 8)  # brow
        for s in (-1, 1):
            tube(bm, smooth_curve([((s * .74, .7, .0), .15), ((s * .66, 1.2, -.12), .2), ((s * .36, 1.46, -.22), .14)]), 8)   # cheek bone
            tube(bm, smooth_curve([((s * .8, .35, .55), .2), ((s * 1.25, .05, .85), .15), ((s * 1.95, -.45, 1.35), .035)]), 8)  # long pointed ear
        tube(bm, smooth_curve([((0, 1.5, .3), .1), ((0, 1.72, .02), .13), ((0, 1.68, -.12), .15)]), 8)  # nose
        tube(bm, smooth_curve([((-.46, 1.16, -.42), .1), ((0, 1.47, -.4), .12), ((.46, 1.16, -.42), .1)]), 10)  # upper lip
    ob = sculpt(skull, .045, 3, 14000, None); me = ob.data
    for v in me.vertices:
        for s in (-1, 1):
            d = Vector(((v.co.x - s * .33) / .27, (v.co.y - 1.6) / .55, (v.co.z - .14) / .23)).length
            if d < 1: v.co.y -= .42 * (1 - d * d)                 # sunken sockets
            h = Vector(((v.co.x - s * .56) / .22, (v.co.y - 1.1) / .5, (v.co.z + .42) / .28)).length
            if h < 1: v.co -= Vector((s * .16, .1, 0)) * (1 - h * h)   # hollow cheeks
        if v.co.y > 1.2 and abs(v.co.x) < .5: v.co.y += .03 * math.sin(v.co.x * 38) * max(0, 1 - abs(v.co.z + .52) * 6)  # lip wrinkles
        v.co += v.normal * ((ridged(v.co, (3, 3, 2)) - .45) * .04)
    me.update(); d = ob.modifiers.new("d", "DECIMATE"); d.ratio = 4200 / len(me.polygons); apply_mods(ob); ob.data.shade_smooth()
    def face(p, n, ao, b):
        c = skin((2.5, 2.5, 1.2), blood=-.1)(p, n, ao, b)
        for s in (-1, 1): c = mix(c, srgb("070404"), 1.5 - 2.6 * Vector(((p.x - s * .33) / .5, (p.y - 1.4) / .9, (p.z - .13) / .4)).length * .9)
        if p.y > .9 and p.z < -.3: c = mix(c, srgb("1c0806"), (-.32 - p.z) * 6)
        return c
    fin(ob, "sw_skull", face, mirror=False)
    b = Builder(5); r = b.rng   # upper + lower teeth
    def teeth(b, up):
        for i in range(17):
            a = (i / 16 - .5) * 2.5; x = .5 * math.sin(a); y = .86 + .62 * math.cos(a) ; L = r.uniform(.16, .4) * (1.25 if abs(i - 8) in (3, 4) else 1)
            z = -.42 if up else .02; b.cyl((x, y, z), (x * .96, y + r.uniform(-.03, .05), z + (-L if up else L)), .05, mix(srgb("b8a06a"), srgb("5b3a20"), r.random() * .7), .006, 6)
    teeth(b, True); ob = b.build("t"); paint(ob, None, ao=.3); export(ob, "sw_teeth")
    def jaw(bm):  # origin at hinge; closed pose
        tube(bm, smooth_curve([((-.62, 0, 0), .15), ((-.56, .5, -.3), .16), ((-.3, 1.0, -.42), .17), ((0, 1.18, -.44), .18), ((.3, 1.0, -.42), .17), ((.56, .5, -.3), .16), ((.62, 0, 0), .15)]), 10)
        ball(bm, (0, .6, -.42), (.42, .5, .1))
    ob = sculpt(jaw, .05, 3, 1300, sinew(.03)); paint(ob, lambda p, n, ao, b: mix(skin()(p, n, ao, b), srgb("200a07"), .3 + fbm(p, 1) * .6 + (n.z > .4) * .8)); export(ob, "sw_jaw")
    b = Builder(6); r = b.rng
    for i in range(15):
        a = (i / 14 - .5) * 2.4; x = .46 * math.sin(a); y = .55 + .56 * math.cos(a); L = r.uniform(.18, .36)
        b.cyl((x, y, -.34), (x * .95, y, -.34 + L), .05, mix(srgb("b8a06a"), srgb("4b2a18"), r.random() * .7), .006, 6)
    ob = b.build("t2"); paint(ob, None, ao=.3); export(ob, "sw_teeth2")
    # small dead-white eyes deep in the sockets
    b = Builder(2)
    for sd in (-1, 1): b.lathe([(.105 * math.sin(a), -.105 * math.cos(a)) for a in [math.pi * i / 8 for i in range(9)]], srgb("fff6dc"), (sd * .33, 1.29, .15), seg=14)
    ob = b.build("eyes"); paint(ob, None, ao=0); export(ob, "sw_eyes")
    # greasy hair: clumped strands draped over the skull, parted in the middle, hanging past the jaw
    b = Builder(11); r = b.rng; cc = Vector((0, .5, .5)); rad = Vector((.98, 1.12, 1.06))
    for s in (-1, 1):
        for i in range(105):
            u = (i + r.random()) / 105; az = math.radians(47 + u * 137) if u > .07 else math.radians(r.uniform(33, 46))
            lay = r.uniform(0, .14); L = r.uniform(1.8, 4.9) * (.7 + .5 * math.sin(u * math.pi)); ph = r.uniform(0, 6)
            e = Vector((s * math.sin(az), math.cos(az), 0)); top = Vector((s * .04, .85 * math.cos(az), 0)); pts = []
            for k in range(5):
                t = k / 4; h = top.lerp(e, t); z = math.sqrt(max(0, 1 - min(1, h.length) ** 2)); q = Vector((h.x, h.y, z)).normalized() if k else Vector((h.x, h.y, z))
                pts.append(cc + Vector((q.x * rad.x, q.y * rad.y, q.z * rad.z)) * (1 + lay * .6))
            edge = pts[-1]
            for k in range(1, 8):
                g = k / 7; pts.append(edge + Vector((e.x * .1 * math.sin(k * .8 + ph) - s * .12 * g, e.y * .12 * math.sin(k * .9 + ph) - .1 * g, -L * g)))
            ax = Vector((-e.y, e.x, 0)).normalized(); w = r.uniform(.03, .095)
            col = mix(HAIR, srgb("2b2420"), r.random() * .7)
            for k in range(len(pts) - 1):
                f = lambda j: w * (1.25 if j < 5 else max(.08, 1 - (j - 4) / 7.5))
                tw = Vector((0, 0, 0)) if k < 4 else e * .06 * math.sin(k + ph)
                b.poly([pts[k] - ax * f(k) - tw, pts[k] + ax * f(k) + tw, pts[k + 1] + ax * f(k + 1) + tw, pts[k + 1] - ax * f(k + 1) - tw], col, True)
    ob = b.build("hair"); paint(ob, lambda p, n, ao, c: mix(c, srgb("5a5048"), max(0, ridged(p, (9, 9, .4)) - .6) * .9), ao=.6, dist=.6, rays=10); export(ob, "sw_hair")

import sys
for part in sys.argv[1:] or ["limbs", "torso", "head"]:
    reset(); globals()[part]()
