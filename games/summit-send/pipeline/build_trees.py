"""Photo-style trees. Blender grows every needle of a snowy branch, renders it to a branch atlas, then trees are built from
bent branch cards, and each finished tree is rendered once more as the far-away picture. -> cache/trees.npz + assets/trees.blend

Usage: build_trees.py            (renders both atlases, about a minute)
"""
import math, os, sys
import numpy as np, bpy
from mathutils import Vector
from geo import D
rng = np.random.default_rng(7); T = 1024; THREADS = 1
unit = lambda v: v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-9)

# ---------------------------------------------------------------- scene helpers
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.use_denoising = False; sc.render.threads_mode = 'FIXED'; sc.render.threads = THREADS
    sc.render.film_transparent = True; sc.view_settings.view_transform = 'Standard'; sc.render.image_settings.color_mode = 'RGBA'; sc.cycles.max_bounces = 3; sc.cycles.transparent_max_bounces = 24
    return sc
def world(sc, top, side, power=1.0):
    w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True; t = w.node_tree; b = t.nodes['Background']; b.inputs[1].default_value = power
    g = t.nodes.new('ShaderNodeTexCoord'); s = t.nodes.new('ShaderNodeSeparateXYZ'); m = t.nodes.new('ShaderNodeMapRange'); m.inputs[1].default_value = -1; r = t.nodes.new('ShaderNodeMix'); r.data_type = 'RGBA'
    r.inputs[6].default_value = (*side, 1); r.inputs[7].default_value = (*top, 1); t.links.new(g.outputs['Generated'], s.inputs[0]); t.links.new(s.outputs[2], m.inputs[0]); t.links.new(m.outputs[0], r.inputs[0]); t.links.new(r.outputs[2], b.inputs[0])
def sun(sc, power, el, az, size=.05):
    l = bpy.data.lights.new('sun', 'SUN'); l.energy = power; l.angle = size; o = bpy.data.objects.new('sun', l); sc.collection.objects.link(o); o.rotation_euler = (math.radians(90 - el), 0, math.radians(az)); return o
def soup(sc, name, V, F, C=None, mat=None, smooth=False, uv=None):
    me = bpy.data.meshes.new(name); me.vertices.add(len(V)); me.vertices.foreach_set('co', np.asarray(V, np.float32).ravel()); s = F.shape[1]; me.loops.add(F.size); me.loops.foreach_set('vertex_index', F.astype(np.int32).ravel())
    me.polygons.add(len(F)); me.polygons.foreach_set('loop_start', np.arange(0, F.size, s, dtype=np.int32)); me.update(calc_edges=True); me.polygons.foreach_set('use_smooth', np.full(len(F), smooth))
    if C is not None: a = me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT'); a.data.foreach_set('color', np.c_[C, np.ones(len(V))].astype(np.float32).ravel())
    if uv is not None: u = me.uv_layers.new(name='UV'); u.data.foreach_set('uv', uv[F.ravel()].astype(np.float32).ravel())
    if mat: me.materials.append(mat)
    o = bpy.data.objects.new(name, me); sc.collection.objects.link(o); return o
def needle_mat():
    m = bpy.data.materials.new('needle'); m.use_nodes = True; t = m.node_tree; b = t.nodes['Principled BSDF']; b.inputs['Roughness'].default_value = .6; b.inputs['Specular IOR Level'].default_value = .25
    v = t.nodes.new('ShaderNodeVertexColor'); v.layer_name = 'Col'; t.links.new(v.outputs[0], b.inputs['Base Color']); return m
def snow_mat():
    m = bpy.data.materials.new('snow'); m.use_nodes = True; t = m.node_tree; b = t.nodes['Principled BSDF']; b.inputs['Base Color'].default_value = (.9, .93, .97, 1); b.inputs['Roughness'].default_value = .75
    
    n = t.nodes.new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = 60; u = t.nodes.new('ShaderNodeBump'); u.inputs['Strength'].default_value = .35; u.inputs['Distance'].default_value = .01; t.links.new(n.outputs[0], u.inputs['Height']); t.links.new(u.outputs[0], b.inputs['Normal']); return m
def shot(sc, center, half_w, half_h, direction, px, samples):
    c = bpy.data.cameras.new('c'); c.type = 'ORTHO'; c.ortho_scale = 2 * max(half_w, half_h); o = bpy.data.objects.new('c', c); sc.collection.objects.link(o); sc.camera = o
    d = Vector(direction).normalized(); o.location = Vector(center) - d * 60; o.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler(); c.clip_end = 200
    sc.render.resolution_x, sc.render.resolution_y = px; sc.cycles.samples = samples; f = f'{D}/_shot{os.getpid()}.png'; sc.render.filepath = f; bpy.ops.render.render(write_still=True)
    im = bpy.data.images.load(f, check_existing=False); a = np.empty(px[0] * px[1] * 4, np.float32); im.pixels.foreach_get(a); bpy.data.images.remove(im); bpy.data.objects.remove(o); os.remove(f); return a.reshape(px[1], px[0], 4)[::-1]

# ---------------------------------------------------------------- one branch, needle by needle
def twig(a, b, bend, n):
    t = np.linspace(0, 1, n)[:, None]; side = np.array([-(b - a)[1], (b - a)[0], 0]); return a + (b - a) * t + side * bend * np.sin(np.pi * t) * .5 + np.array([0, 0, -1]) * .05 * t ** 2 * np.linalg.norm(b - a)
def needles(P, per, L, W, green, frost, spread=1.0, tuft=False):
    d = np.diff(P, axis=0); s = np.r_[0, np.cumsum(np.linalg.norm(d, axis=1))]; n = max(6, int(s[-1] * per)); t = np.sort(rng.uniform(0, s[-1], n))
    if tuft: t = np.round(t / .035) * .035 + rng.normal(0, .003, n)
    q = np.stack([np.interp(t, s, P[:, k]) for k in range(3)], -1); i = np.clip(np.searchsorted(s, t) - 1, 0, len(d) - 1); f = unit(d[i]); roll = rng.uniform(0, 2 * np.pi, n)
    up = np.array([0, 0, 1.]); sd = unit(np.cross(f, up)); u2 = np.cross(sd, f); o = sd * np.cos(roll)[:, None] + u2 * np.sin(roll)[:, None]
    ang = np.radians(rng.uniform(32, 62, n) * spread)[:, None]; dirn = f * np.cos(ang) + o * np.sin(ang); l = (L * rng.uniform(.65, 1.15, n))[:, None]; wv = unit(np.cross(dirn, up) + 1e-4) * W * .5
    V = np.stack([q - wv, q + wv, q + dirn * l * .6 + wv * .8, q + dirn * l * .6 - wv * .8, q + dirn * l], 1).reshape(-1, 3); k = np.arange(n)[:, None] * 5
    F = np.vstack([k + [0, 1, 2], k + [0, 2, 3], k + [3, 2, 4]]); g = np.array(green) * rng.uniform(.6, 1.45, n)[:, None] * (1 + rng.normal(0, .07, (n, 3))); w = (np.sin(roll) > .2) * rng.random(n) < 0
    fr = np.clip(frost * (rng.random(n) + .5 * np.sin(roll)), 0, 1)[:, None]; g = g * (1 - fr) + np.array([.72, .78, .84]) * fr
    return V, F, np.repeat(np.clip(g, 0, 1), 5, 0)
def tube(P, R, sides=7, lift=0., squash=1., rough=.0):
    f = unit(np.gradient(P, axis=0)); s = unit(np.cross(f, [0, 0, 1.])); u = np.cross(s, f); a = np.arange(sides) / sides * 2 * np.pi; n = len(P); R = np.asarray(R) * np.ones(n)
    r = R[:, None] * (1 + rough * rng.normal(size=(n, sides))); V = (P + [0, 0, lift])[:, None] + s[:, None] * (np.cos(a) * r)[..., None] + u[:, None] * (np.sin(a) * r * squash)[..., None]; V = V.reshape(-1, 3)
    i = np.arange(n - 1)[:, None] * sides; j = np.arange(sides); k = (j + 1) % sides; return V, np.stack([i + j, i + k, i + sides + k, i + sides + j], -1).reshape(-1, 4)
def snow_on(P, r, cover, lift):
    """Pillows of snow lying along a twig, with gaps where it has slipped off."""
    out = []; n = 40; t = np.linspace(0, 1, n); s = np.linspace(0, 1, len(P)); Q = np.stack([np.interp(t, s, P[:, k]) for k in range(3)], -1)
    h = np.interp(t, np.linspace(0, 1, 11), rng.random(11)) + .18 * np.interp(t, np.linspace(0, 1, 23), rng.random(23)) + cover - .75; h = np.clip(h * 2.2, 0, 1) ** .5 * np.clip(np.minimum(t, 1 - t) * 9, 0, 1) ** .5
    if h.max() > .1: out.append(tube(Q + rng.normal(0, .004, Q.shape), np.maximum(r * h * (1 - .45 * t), 1e-4), 9, lift, .62, .07))
    return out
def branch(kind, seed):
    """Branch along +X, 1 long, seen from above; returns needle, wood and snow geometry."""
    global rng; rng = np.random.default_rng(seed); ne, wo, sn = [], [], []; ax = twig(np.zeros(3), np.array([1, rng.uniform(-.03, .03), 0.]), rng.uniform(-.06, .06), 24)
    K = dict(spruce=dict(n=19, per=1000, L=.036, W=.0042, g=(.055, .105, .058), fr=.2, cover=.5, r=.019), dark=dict(n=19, per=1100, L=.036, W=.0042, g=(.04, .082, .046), fr=.08, cover=.27, r=.015),
             side=dict(n=24, per=1000, L=.036, W=.0042, g=(.045, .09, .05), fr=.12, cover=.42, r=.016), sideheavy=dict(n=24, per=800, L=.036, W=.0045, g=(.045, .085, .055), fr=.4, cover=.9, r=.034),
             heavy=dict(n=17, per=800, L=.036, W=.0045, g=(.045, .085, .055), fr=.4, cover=.82, r=.036), larch=dict(n=13, per=130, L=.03, W=.003, g=(.2, .14, .07), fr=.45, cover=.38, r=.011), birch=dict(n=12, per=0, L=0, W=0, g=(.1, .07, .06), fr=.6, cover=.45, r=.007))[kind]
    lines = [(ax, .013)]; m = K['n']
    for i in range(m):
        t = .1 + .86 * i / m; w = (.215 * math.sin(math.pi * min(1, t * .9 + .2)) ** .8 * (1.12 - .55 * t)) * rng.uniform(.8, 1.12)
        for sd in ((-1, 1) if not kind.startswith('side') else (-1,)):
            a = np.array([np.interp(t, np.linspace(0, 1, 24), ax[:, k]) for k in range(3)]); an = math.radians(rng.uniform(40, 56)); b = a + np.array([math.cos(an), sd * math.sin(an), rng.uniform(-.12, .03)]) * w / math.sin(an) * .92
            if kind.startswith('side'): b = a + np.array([math.cos(an) * .55, rng.uniform(-.15, .15), -math.sin(an)]) * w * 1.75
            if b[0] > 1.0: b = a + (b - a) * (1.0 - a[0]) / (b[0] - a[0])
            p = twig(a, b, sd * rng.uniform(-.2, .05), 12); lines.append((p, .006))
            for q in (.35, .6, .8) if kind != 'birch' else (.25, .45, .62, .78, .9):                     # second order twigs
                if rng.random() < .85:
                    a2 = p[int(q * 11)]; s2 = 1 if rng.random() < .5 else -1; an2 = math.atan2(b[1] - a[1], b[0] - a[0]) + s2 * math.radians(rng.uniform(32, 50)); l2 = w * rng.uniform(.28, .5) * (1.25 - q * .6)
                    e2 = a2 + (np.array([math.cos(an2), math.sin(an2), rng.uniform(-.1, .05)]) if not kind.startswith('side') else np.array([rng.uniform(-.7, .7), rng.uniform(-.2, .2), -.8])) * l2; e2[0] = min(e2[0], 1.0); lines.append((twig(a2, e2, 0, 7), .0035))
    for p, r in lines:
        wo.append(tube(p, np.linspace(r, r * .35, len(p)) * (1 if kind != 'birch' else .8), 5))
        if K['per']: ne.append(needles(p, K['per'], K['L'], K['W'], K['g'], K['fr'], tuft=kind == 'larch', spread=1.35 if kind == 'larch' else 1))
        sn += snow_on(p, K['r'] * (1.15 if r > .01 else 1 if r > .005 else .72), K['cover'], .012 if K['per'] > 200 else .004)
    return ne, wo, sn
def join(parts):
    V, F, C, o = [], [], [], 0
    for p in parts: V.append(p[0]); F.append(p[1] + o); o += len(p[0]); C += [p[2]] if len(p) > 2 else []
    return np.vstack(V), np.vstack(F), (np.vstack(C) if C else None)

# ---------------------------------------------------------------- atlas
RECT = dict(spruce1=(0, 0, 512, 256), spruce2=(512, 0, 512, 256), dark=(0, 256, 512, 256), heavy=(512, 256, 512, 256), larch=(0, 512, 512, 256), birch=(512, 512, 512, 256), bark=(0, 768, 85, 256), birchbark=(85, 768, 85, 256), larchbark=(170, 768, 86, 256), side=(256, 768, 384, 256), sideheavy=(640, 768, 384, 256))
def fractal(h, w, beta, r):
    f = np.hypot(np.fft.fftfreq(h)[:, None] * (h / w if h > w else 1), np.fft.rfftfreq(w)[None]); f[0, 0] = 1; a = f ** -beta; a[0, 0] = 0; z = np.fft.irfft2(a * np.exp(2j * np.pi * r.random(f.shape)), s=(h, w)); return z / z.std()
def pool(fn, jobs):
    """Run each render in its own Blender process, four at a time (bpy cannot be re-imported by multiprocessing)."""
    import pickle, subprocess; from concurrent.futures import ThreadPoolExecutor
    def go(i):
        p = f'{D}/_job{i}.pkl'; pickle.dump((fn.__name__, jobs[i]), open(p, 'wb')); subprocess.run([sys.executable, '-W', 'ignore', __file__, '--job', p], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); r = pickle.load(open(p, 'rb')); os.remove(p); return r
    with ThreadPoolExecutor(4) as ex: return list(ex.map(go, range(len(jobs))))
def bleed(a):
    """Spread colour into the see-through area so edges never show a dark halo."""
    from scipy.ndimage import distance_transform_edt
    k = a[..., 3] > .5; i = distance_transform_edt(~k, return_distances=False, return_indices=True) if k.any() else None
    if i is not None: a[..., :3] = np.where(k[..., None], a[..., :3], a[i[0], i[1], :3])
    return a
CARDS = (('spruce1', 'spruce', 3), ('spruce2', 'spruce', 11), ('dark', 'dark', 5), ('heavy', 'heavy', 8), ('larch', 'larch', 4), ('birch', 'birch', 9), ('side', 'side', 12), ('sideheavy', 'sideheavy', 13))
def one_card(job):
    name, kind, seed = job; sc = reset(); side = kind.startswith('side'); world(sc, (1.05, 1.05, 1.08), (.62, .66, .72), 1.0); sun(sc, 1.2, 58, 35, .3); nm, sm = needle_mat(), snow_mat(); ne, wo, sn = branch(kind, seed)
    if ne: soup(sc, 'needles', *join(ne), nm)
    V, F, _ = join(wo); soup(sc, 'wood', V, F, np.tile([.11, .075, .055], (len(V), 1)), nm, True)
    if sn: V, F, _ = join(sn); soup(sc, 'snow', V, F, None, sm, True)
    x, y, w, h = RECT[name]; hh = .502 * h / w; a = shot(sc, (.5, 0, .06 - hh) if side else (.5, 0, 0), .502, hh, (0, 1, 0) if side else (0, 0, -1), (w, h), 28).copy()
    a[..., 3] = np.clip(a[..., 3] * 1.35, 0, 1); return name, bleed(a)
def atlas():
    A = np.zeros((T, T, 4), np.float32)
    for name, a in pool(one_card, CARDS): x, y, w, h = RECT[name]; A[y:y + h, x:x + w] = a
    r = np.random.default_rng(2)
    for name, base, rough in (('bark', (.30, .25, .22), .5), ('birchbark', (.80, .79, .76), .12), ('larchbark', (.36, .27, .22), .6)):
        x, y, w, h = RECT[name]; n = fractal(h, w, 1.1, r); fine = fractal(h, w, .5, r); c = np.array(base) * (1 + .12 * n + .1 * fine)[..., None]
        if name == 'birchbark':
            line = np.stack([np.convolve(q, np.ones(13) / 3.6, 'same') for q in fractal(h, w, .15, r)]); k = np.clip((line - 1.9) * 1.5, 0, 1)[..., None]; c = c * (1 - k) + np.array([.1, .09, .09]) * k
        else: k = np.clip((np.abs(fractal(h, w, .9, r)) < .18) * 1.0, 0, 1)[..., None]; c = c * (1 - rough * k)
        sn = np.clip((np.sin(np.linspace(0, 2 * np.pi, w))[None] + .55 * n - 1.0) * 3, 0, 1)[..., None]; c = c * (1 - sn) + np.array([.88, .92, .97]) * sn; A[y:y + h, x:x + w] = np.concatenate([np.clip(c, 0, 1), np.ones((h, w, 1))], -1)
    return A

# ---------------------------------------------------------------- trees from bent cards. Built in studs, +Y up, trunk base at the origin.
class Tree:
    def __init__(s): s.V, s.N, s.U, s.F = [], [], [], []
    def add(s, V, N, U, F): o = sum(map(len, s.V)); s.V.append(V); s.N.append(N); s.U.append(U); s.F.append(F + o)
    def out(s): return np.vstack(s.V), unit(np.vstack(s.N)), np.vstack(s.U), np.vstack(s.F)
def uvrect(name, u, v): x, y, w, h = RECT[name]; return np.c_[(x + 1.5 + u * (w - 3)) / T, (y + 1.5 + v * (h - 3)) / T]
def trunk(t, H, r, bark, lean, sides=9, rows=5):
    y = np.linspace(-1.5, H, rows); a = np.arange(sides + 1) / sides * 2 * np.pi; k = 1 - np.clip(y / H, 0, 1) * .93; R = r * k; R[0] = r * 1.25
    V = np.stack([lean[0] * (y[:, None] / H) ** 2 + np.cos(a) * R[:, None], y[:, None] * np.ones(sides + 1), lean[1] * (y[:, None] / H) ** 2 + np.sin(a) * R[:, None]], -1).reshape(-1, 3); N = np.stack([np.cos(a) + 0 * y[:, None], 0 * a + 0 * y[:, None], np.sin(a) + 0 * y[:, None]], -1).reshape(-1, 3)
    U = uvrect(bark, np.tile(a / 2 / np.pi, rows), np.repeat(np.linspace(1, 0, rows), sides + 1)); i = np.arange(rows - 1)[:, None] * (sides + 1); j = np.arange(sides); q = np.stack([i + j, i + j + 1, i + sides + 2 + j, i + sides + 1 + j], -1).reshape(-1, 4); t.add(V, N, U, np.vstack([q[:, [0, 2, 1]], q[:, [0, 3, 2]]]))
def card(t, base, yaw, L, W, rise, droop, roof, name, flip, segs=3, roll=0.):
    """Branch card: `rise` start pitch, `droop` how far the tip sags, `roof` how far both edges fold down."""
    s = np.linspace(0, 1, segs + 1); x = L * s * math.cos(rise); y = L * s * math.sin(rise) - droop * L * s ** 2; f = np.array([math.cos(yaw), 0, math.sin(yaw)]); n = np.array([-f[2], 0, f[0]]); V, N, U = [], [], []
    for i in range(segs + 1):
        for e in (-1, 0, 1):
            w = W * .5 * e; V.append(base + f * x[i] + n * w + np.array([0, y[i] - abs(e) * roof * W * .5 + roll * w, 0])); N.append(f * (.35 + .5 * s[i]) + n * e * .45 + np.array([0, .8, 0])); U.append((s[i], .5 + .5 * e * (-1 if flip else 1)))
    k = np.arange(segs)[:, None] * 3; q = np.vstack([k + [0, 1, 4, 3], k + [1, 2, 5, 4]]); U = np.array(U); t.add(np.array(V), np.array(N), uvrect(name, U[:, 0], U[:, 1]), np.vstack([q[:, [0, 1, 2]], q[:, [0, 2, 3]]]))
def fin(t, base, yaw, L, D, rise, droop, name):
    """The needles that hang under a branch, seen from the side."""
    s = np.linspace(.02, 1, 3); f = np.array([math.cos(yaw), 0, math.sin(yaw)]); n = np.array([-f[2], 0, f[0]]); y = L * s * math.sin(rise) - droop * L * s ** 2; top = base + f * (L * s * math.cos(rise))[:, None] + np.c_[0 * s, y + D * .14, 0 * s]
    V = np.stack([top, top - [0, D, 0]], 1).reshape(-1, 3); N = np.repeat(f[None] * .7 + [0, .55, 0], 6, 0) + n * .2; U = uvrect(name, np.repeat(s, 2), np.tile([0, 1.], 3)); k = np.arange(2)[:, None] * 2; t.add(V, N, U, np.vstack([k + [0, 1, 3], k + [0, 3, 2]]))
def conifer(seed, H=17., R=3.3, levels=25, names=('spruce1', 'spruce2', 'dark'), low=.05, droop=.42, bark='bark', shape=.74, per=7, wide=.58, rise=.16, thin=0., side='side'):
    r = np.random.default_rng(seed); t = Tree(); lean = r.normal(0, .25, 2); trunk(t, H, H * .017, bark, lean); yaw = r.uniform(0, 6.3)
    for i in range(levels):
        q = i / (levels - 1); h = H * (low + (.965 - low) * q ** .84); L = R * ((1 - q) ** shape * .92 + .13) * (1 - .35 * max(0, .12 - q) / .12); n = max(3, round(per * (1 - .45 * q))); yaw += 2.4
        for j in range(n):
            if r.random() < thin: continue
            a = yaw + j / n * 2 * math.pi + r.normal(0, .16); l = L * r.uniform(.78, 1.14); b = np.array([lean[0] * (h / H) ** 2, h + r.normal(0, .02 * H / levels * 8), lean[1] * (h / H) ** 2]); up = rise + .75 * q ** 2 + r.normal(0, .07)
            card(t, b, a, l, max(l * wide, .5), up, droop * (1 - .75 * q) * r.uniform(.8, 1.2), .55 - .2 * q, names[r.integers(len(names))], r.random() < .5, 2, r.normal(0, .15))
            if side: fin(t, b, a, l * .97, l * .5, up, droop * (1 - .75 * q), side)
    for a in (0, math.pi / 2): card(t, np.array([lean[0], H * .9, lean[1]]), a, H * .11, H * .03, math.pi / 2 - .02, 0, 0, names[0], False, 1)
    return t.out()
def broadleaf(seed, H=13., bark='birchbark', names=('birch',), spread=.55):
    r = np.random.default_rng(seed); t = Tree(); lean = r.normal(0, .7, 2); trunk(t, H, H * .013, bark, lean, 7)
    for i in range(30):
        q = r.uniform(.2, .97); h = H * q; a = i * 2.4 + r.normal(0, .3); l = H * (.34 * math.sin(math.pi * min(1, q * .75 + .18)) + .04) * r.uniform(.75, 1.2); b = np.array([lean[0] * q * q, h, lean[1] * q * q])
        card(t, b, a, l, l * .55, r.uniform(.65, 1.05) * spread / .55, .12, .15, names[0], r.random() < .5, 2, r.normal(0, .5))
        if i % 2: card(t, b, a, l * .92, l * .5, r.uniform(.8, 1.1) * spread / .55, .1, -.9, names[0], r.random() < .5, 2, 1.2)
    return t.out()
SPECIES = dict(
    SpruceA=lambda: conifer(1), SpruceB=lambda: conifer(2, H=20, R=3.6, levels=28), SpruceC=lambda: conifer(3, H=18, R=2.4, levels=28, droop=.62, per=6, wide=.68),
    SpruceDark=lambda: conifer(4, H=18.5, R=3.5, levels=26, names=('dark', 'dark', 'spruce1')), SpruceBaby=lambda: conifer(5, H=6.2, R=1.9, levels=14, names=('spruce1', 'heavy'), per=6),
    Ghost=lambda: conifer(6, H=13, R=2.3, levels=20, names=('heavy',), droop=1.0, wide=.8, per=7, rise=.02, shape=.6, side='sideheavy'), Larch=lambda: conifer(7, H=17, R=3.3, levels=24, names=('larch',), droop=.2, bark='larchbark', per=7, rise=.12, wide=.6, thin=.06, side=None),
    Birch=lambda: broadleaf(8), Aspen=lambda: broadleaf(9, H=15, spread=.42))
FAR = {n: (i % 5 * 204, i // 5 * 512, 204, 512) for i, n in enumerate(SPECIES)}

def one_far(job):
    """Photograph a tree from the side with soft light; the game shows these beyond ~140 studs."""
    A, n, (V, N, U, F) = job; sc = reset(); world(sc, (1.12, 1.13, 1.17), (.7, .76, .85), 1.0); sun(sc, 1.5, 42, 35, .02); im = bpy.data.images.new('atlas', T, T, alpha=True); im.pixels.foreach_set(A[::-1].astype(np.float32).ravel()); im.pack()
    m = bpy.data.materials.new('card'); m.use_nodes = True; t = m.node_tree; b = t.nodes['Principled BSDF']; b.inputs['Roughness'].default_value = .8; x = t.nodes.new('ShaderNodeTexImage'); x.image = im; x.interpolation = 'Cubic'; t.links.new(x.outputs[0], b.inputs['Base Color']); t.links.new(x.outputs[1], b.inputs['Alpha'])
    uv = np.c_[U[:, 0], 1 - U[:, 1]]; o = soup(sc, n, np.c_[V[:, 0], -V[:, 2], V[:, 1]], F, None, m, True, uv); o.data.normals_split_custom_set_from_vertices(np.c_[N[:, 0], -N[:, 2], N[:, 1]].tolist())
    H = V[:, 1].max() * 1.01; W = max(np.abs(V[:, [0, 2]]).max() * 1.02, H * 204 / 512 / 2); H2 = max(H, W * 2 * 512 / 204); W = H2 * 204 / 512 / 2
    a = shot(sc, (0, 0, H2 / 2), W, H2 / 2, (0, 1, 0), (408, 1024), 14); al = a[..., 3:]; pre = (a[..., :3] * al).reshape(512, 2, 204, 2, 3).mean((1, 3)); al = al.reshape(512, 2, 204, 2, 1).mean((1, 3))
    a = np.concatenate([pre / np.maximum(al, 1e-3), np.clip(al * 1.5, 0, 1)], -1); return n, bleed(a), (W, H2)
def far_atlas(A, trees):
    B = np.zeros((T, T, 4), np.float32); tops = {}
    for n, a, s in pool(one_far, [(A, n, t) for n, t in trees.items()]): x, y, w, h = FAR[n]; B[y:y + h, x:x + w] = a; tops[n] = s
    return B, tops

if __name__ == '__main__' and '--job' in sys.argv:
    import pickle; p = sys.argv[-1]; fn, job = pickle.load(open(p, 'rb')); r = globals()[fn](job); pickle.dump(r, open(p, 'wb')); sys.exit()
if __name__ == '__main__':
    from PIL import Image
    import time; t0 = time.time(); stage = f'{D}/_atlas.npy'; A = np.load(stage) if '--keep-atlas' in sys.argv and os.path.exists(stage) else atlas(); np.save(stage, A); print(f'branches {time.time() - t0:.0f}s', flush=True); trees = {n: f() for n, f in SPECIES.items()}; B, tops = far_atlas(A, trees); q = lambda a: (np.clip(a, 0, 1) * 255 + .5).astype(np.uint8)
    out = dict(atlas=q(A), far=q(B)); import json
    for n, (V, N, U, F) in trees.items(): out |= {f'{n}_v': V.astype(np.float32), f'{n}_n': N.astype(np.float32), f'{n}_u': U.astype(np.float32), f'{n}_f': F.astype(np.uint16)}; print(n, len(V), 'verts', len(F), 'tris')
    np.savez_compressed(f'{D}/trees.npz', head=json.dumps(dict(species=list(SPECIES), far={n: list(FAR[n]) + [round(float(k), 3) for k in tops[n]] for n in SPECIES})), **out)
    Image.fromarray(q(A)).save(f'{D}/tree_atlas.png'); Image.fromarray(q(B)).save(f'{D}/tree_far.png')
