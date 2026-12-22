"""Powder pictures for the snow spray, rendered in Cycles.

A 4 x 4 atlas, "snow", with one picture per cell, and Snow_0..15, the flat cards that show them:
  0-5 soft powder puffs, 6-9 stretched spray sheets (thrown toward +X, dense at -X), 10-12 flying grains, 13 flake, 14 soft glow, 15 soft round shadow.
Puffs and sheets are real volumes (scattering snow dust) with thousands of tiny snow grains in them, lit by a low sun and the sky.

  build_snow.py [cell ...] [--no-pack] [--no-files]     no cell = all; every cell is cached, so one can be redone alone
"""
import math, os, sys, time, numpy as np, bpy
import build_assets as A
C = 256                                                                  # cell size, pixels
OUT = f'{A.CACHE}/snow'; os.makedirs(OUT, exist_ok=True)

class Nodes:
    """Short-hand for building a shader out of maths."""
    def __init__(s, tree): s.t = tree
    def new(s, kind, *ins, **props):
        n = s.t.nodes.new('ShaderNode' + kind)
        for k, v in props.items(): setattr(n, k, v)
        for i, v in enumerate(ins):
            if v is None: continue
            if hasattr(v, 'links'): s.t.links.new(v, n.inputs[i])
            else: n.inputs[i].default_value = v
        return n
    def m(s, op, *a): return s.new('Math', *a, operation=op).outputs[0]
    def v(s, op, *a): return s.new('VectorMath', *a, operation=op).outputs[0]
    def noise(s, vec, w, scale, detail=6, rough=.6, warp=0): return s.new('TexNoise', vec, w, scale, detail, rough, 2., None, None, warp, noise_dimensions='4D').outputs[0]
    def step(s, a, b, x): n = s.new('MapRange', x, a, b, 0., 1., interpolation_type='SMOOTHSTEP'); return n.outputs[0]

def scene(samples):
    bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; sc.render.engine = 'CYCLES'; cy = sc.cycles; cy.device = 'CPU'; cy.samples = samples; cy.use_adaptive_sampling = True; cy.adaptive_threshold = .02; cy.use_denoising = True; cy.volume_bounces = 4; cy.max_bounces = 6; cy.volume_step_rate = 2.0; cy.volume_biased = True
    sc.render.threads_mode = 'FIXED'; sc.render.threads = 2; sc.render.film_transparent = True; sc.render.resolution_x = sc.render.resolution_y = C; sc.view_settings.view_transform = 'Standard'; sc.render.image_settings.file_format = 'OPEN_EXR'; sc.render.image_settings.color_mode = 'RGBA'; sc.render.image_settings.color_depth = '32'
    w = sc.world = bpy.data.worlds.new('sky'); w.use_nodes = True; b = w.node_tree.nodes['Background']; b.inputs[0].default_value = (.70, .82, 1, 1); b.inputs[1].default_value = .62
    for e, rot, col, ang in ((3.6, (math.radians(52), 0, math.radians(-38)), (1, .95, .87), 4), (1.3, (math.radians(-68), 0, math.radians(30)), (1, .93, .84), 12)):      # low sun from the side, and a rim of light through the cloud
        l = bpy.data.lights.new('sun', 'SUN'); l.energy = e; l.color = col; l.angle = math.radians(ang); o = bpy.data.objects.new('sun', l); o.rotation_euler = rot; sc.collection.objects.link(o)
    cam = bpy.data.cameras.new('c'); cam.type = 'ORTHO'; cam.ortho_scale = 2; o = bpy.data.objects.new('c', cam); o.location = (0, -6, 0); o.rotation_euler = (math.pi / 2, 0, 0); sc.collection.objects.link(o); sc.camera = o; return sc

def cloud(sc, density, half=(.99, .55, .99)):
    """A box filled with white, scattering dust; density(nodes, p) gives how much."""
    x, y, z = half; me = bpy.data.meshes.new('box'); me.from_pydata([(a * x, b * y, c * z) for a in (-1, 1) for b in (-1, 1) for c in (-1, 1)], [], [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]); ob = bpy.data.objects.new('box', me); sc.collection.objects.link(ob)
    mt = bpy.data.materials.new('dust'); mt.use_nodes = True; t = mt.node_tree; t.nodes.clear(); n = Nodes(t); p = n.new('TexCoord').outputs['Object']; vol = t.nodes.new('ShaderNodeVolumeScatter'); vol.inputs['Color'].default_value = (.985, .99, 1, 1); vol.inputs['Anisotropy'].default_value = .25; t.links.new(density(n, p), vol.inputs['Density']); t.links.new(vol.outputs[0], n.new('OutputMaterial').inputs['Volume']); me.materials.append(mt)

def grains(sc, P, R, D=None, stretch=None):
    """Snow crystals as small lumps: centres, radii, and a direction to smear them along."""
    r = np.random.default_rng(len(P)); V0, F0 = A.ico(1 if len(P) < 900 else 0); n = len(V0); V = np.repeat(V0[None], len(P), 0) * r.uniform(.72, 1.25, (len(P), n, 1)) * R[:, None, None]
    if D is not None: d = A.unit(D); V += (V * d[:, None]).sum(-1, keepdims=True) * d[:, None] * (stretch[:, None, None] - 1)
    V = (V + P[:, None]).reshape(-1, 3); F = (np.array(F0)[None] + np.arange(len(P))[:, None, None] * n).reshape(-1, 3); me = bpy.data.meshes.new('g'); me.vertices.add(len(V)); me.vertices.foreach_set('co', V.astype(np.float32).ravel()); me.loops.add(F.size); me.loops.foreach_set('vertex_index', F.astype(np.int32).ravel()); me.polygons.add(len(F)); me.polygons.foreach_set('loop_start', np.arange(0, F.size, 3, dtype=np.int32)); me.update(calc_edges=True); me.polygons.foreach_set('use_smooth', np.ones(len(F), bool))
    mt = bpy.data.materials.new('snow'); mt.use_nodes = True; b = mt.node_tree.nodes['Principled BSDF']; b.inputs['Base Color'].default_value = (.95, .97, 1, 1); b.inputs['Roughness'].default_value = .5; b.inputs['Subsurface Weight'].default_value = .0; b.inputs['Emission Color'].default_value = (.8, .88, 1, 1); b.inputs['Emission Strength'].default_value = .22; me.materials.append(mt); ob = bpy.data.objects.new('g', me); sc.collection.objects.link(ob)

def shoot(sc):
    f = f'{OUT}/r{os.getpid()}.exr'; sc.render.filepath = f; bpy.ops.render.render(write_still=True); im = bpy.data.images.load(f); im.colorspace_settings.name = 'Non-Color'; p = np.empty(C * C * 4, np.float32); im.pixels.foreach_get(p); os.remove(f); p = p.reshape(C, C, 4)[::-1]; a = np.clip(p[..., 3], 0, 1); return p[..., :3] / np.maximum(a, 1e-3)[..., None], a

def puff(i):
    r = np.random.default_rng(40 + i); sc = scene(26); th = np.arange(7) / 7 * A.TAU + r.uniform(-.35, .35, 7); far = r.uniform(.28, .52, 7); lump = [(f * math.cos(a), r.uniform(-.15, .15), f * math.sin(a) * .9 - .03, r.uniform(.22, .40)) for a, f in zip(th, far)] + [(0, 0, -.02, .46)]
    def dens(n, p):
        q = n.v('ADD', p, n.v('SCALE', n.v('SUBTRACT', n.new('TexNoise', p, 3.1 * i, 1.7, 3., .5, noise_dimensions='4D').outputs[1], (.5, .5, .5)), None, None, .55)); d = None      # billowing balls of dust ...
        for x, y, z, rad in lump: e = n.m('SUBTRACT', 1., n.m('DIVIDE', n.new('VectorMath', q, (x, y, z), operation='DISTANCE').outputs[1], rad * 1.3)); d = e if d is None else n.m('SMOOTH_MAX', d, e, .22)
        f = n.noise(q, 7.7 * i + 1, 3.4, 7, .66, .5); d = n.m('ADD', d, n.m('MULTIPLY', n.m('SUBTRACT', f, .52), 2.7)); w = n.noise(q, 2.2 * i, 11., 5, .7); d = n.m('MULTIPLY', n.step(.0, .75, d), n.m('ADD', .35, n.m('MULTIPLY', w, 1.3)))      # ... torn open by turbulence
        far = n.new('VectorMath', p, operation='LENGTH').outputs[1]; return n.m('MULTIPLY', n.m('MULTIPLY', d, n.step(.98, .66, far)), (4.2, 2.8, 3.6, 2.1, 5.4, 1.6)[i])
    cloud(sc, dens); m = 2600; L = np.array(lump)[r.integers(0, len(lump), m)]; P = L[:, :3] + A.unit(r.normal(size=(m, 3))) * L[:, 3:] * np.abs(r.normal(.95, .30, m))[:, None]; P = P[np.hypot(P[:, 0], P[:, 2]) < r.uniform(.55, .97, m)]; grains(sc, P, np.exp(r.normal(-5.9, .42, len(P)))); return shoot(sc)

def spray(i):
    k = i - 6; r = np.random.default_rng(80 + i); sc = scene(26); wide = (.60, .46, .74, .38)[k]; bend = (.10, -.08, .16, 0)[k]
    def dens(n, p):
        s = n.new('SeparateXYZ', p).outputs; t = n.m('MULTIPLY', n.m('ADD', s[0], 1.), .5); q = n.new('CombineXYZ', n.m('MULTIPLY', s[0], .34), s[1], n.m('DIVIDE', s[2], n.m('ADD', .32, n.m('MULTIPLY', t, .9)))).outputs[0]      # noise drawn out along the flight, opening like a fan
        f = n.noise(q, 5.3 * i, 3.6, 7, .68, .35); g = n.noise(n.v('MULTIPLY', q, (1., 1., 2.4)), 3.1 * i + 4, 7., 4, .7); half = n.m('ADD', .055, n.m('MULTIPLY', n.m('POWER', n.m('MAXIMUM', t, 0.), .72), wide)); mid = n.m('MULTIPLY', n.m('MULTIPLY', t, t), bend); z = n.m('DIVIDE', n.m('ABSOLUTE', n.m('SUBTRACT', s[2], mid)), half); y = n.m('ABSOLUTE', n.m('DIVIDE', s[1], .42))
        body = n.m('SUBTRACT', 1., n.m('ADD', n.m('POWER', z, 1.7), n.m('MULTIPLY', y, y))); d = n.m('ADD', n.m('MULTIPLY', body, .55), n.m('MULTIPLY', n.m('SUBTRACT', f, .49), 2.7)); d = n.m('SUBTRACT', d, n.m('MULTIPLY', n.m('POWER', n.m('MAXIMUM', t, 0.), 1.8), .36)); d = n.m('MULTIPLY', n.step(.0, .8, d), n.m('ADD', .25, n.m('MULTIPLY', g, 1.5))); fall = n.m('ADD', .35, n.m('MULTIPLY', n.m('POWER', n.m('SUBTRACT', 1., n.m('MINIMUM', t, 1.)), 1.5), 1.5))
        return n.m('MULTIPLY', n.m('MULTIPLY', n.m('MULTIPLY', d, fall), n.m('MULTIPLY', n.step(.01, .10, t), n.step(.985, .62, t))), n.m('MULTIPLY', n.step(.97, .8, n.m('ABSOLUTE', s[2])), (11., 13., 9., 15.)[k]))
    cloud(sc, dens); m = 4600; t = r.beta(1.35, 1.9, m) * .97 + .02; half = .05 + t ** .72 * wide * 1.08; z = np.clip(r.normal(0, .44, m), -1.25, 1.25) * half + t * t * bend; ok = (np.abs(z) < .95) & (t < .97 - .1 * r.random(m)); D = np.c_[np.ones(m), np.zeros(m), z / (t + .22) * .7]
    grains(sc, np.c_[2 * t - 1, r.uniform(-.42, .38, m), z][ok], (np.exp(r.normal(-6.05, .5, m)) * (1.15 - .4 * t))[ok], D[ok], r.uniform(1.3, 4.2, m)[ok]); return shoot(sc)

def flying(i):
    k = i - 10; r = np.random.default_rng(120 + i); sc = scene(48); m = (260, 90, 520)[k]; a = r.uniform(0, A.TAU, m); q = np.abs(r.normal(0, .44, m)) + .06 * r.random(m); q = np.where(q > .9, r.uniform(.2, .9, m), q); P = np.c_[np.cos(a) * q, r.uniform(-.5, .5, m), np.sin(a) * q]
    if k == 2: P[:, 2] *= .62; grains(sc, P, np.exp(r.normal(-5.0, .45, m)), np.c_[np.ones(m), np.zeros(m), P[:, 2] * .5], r.uniform(1.5, 5, m))
    else: grains(sc, P, np.exp(r.normal((-4.55, -3.85)[k], .42, m) - .5 * q))
    return shoot(sc)

def radial(): y, x = np.mgrid[0:C, 0:C]; x, y = (x + .5) / C * 2 - 1, 1 - (y + .5) / C * 2; return x, y, np.hypot(x, y)
def flake():
    """One soft stellar crystal, for flakes close to the camera."""
    x, y, r = radial(); a = (np.arctan2(y, x) + math.pi / 6) % (math.pi / 3) - math.pi / 6; u, v = r * np.cos(a), np.abs(r * np.sin(a)); line = lambda d, w: np.exp(-(d / w) ** 2); al = line(v, .030 + .012 * (1 - u)) * (u < .82) * A.smoothstep(.84, .70, u)
    for b, l in ((.26, .16), (.44, .24), (.62, .17)): p, q = u - b, v; s_, c_ = math.sin(math.pi / 3), math.cos(math.pi / 3); f = p * c_ + q * s_; d = np.abs(-p * s_ + q * c_); al = np.maximum(al, line(d, .024) * A.smoothstep(l * 1.2, l * .8, f) * (f > -.02))
    al = np.maximum(al, .9 * line(np.abs(r - .13), .035)); al = np.maximum(np.clip(al * 1.1, 0, 1), .38 * np.exp(-(r / .42) ** 2) * A.smoothstep(.95, .5, r)); return np.ones((C, C, 3)) * [.97, .985, 1], al
def glow(): x, y, r = radial(); return np.ones((C, C, 3)), np.clip((.62 * np.exp(-(r / .30) ** 2) + .38 * np.exp(-(r / .10) ** 2) + .16 * np.exp(-r / .28)) * A.smoothstep(1, .45, r), 0, 1)
def shadow(): x, y, r = radial(); return np.ones((C, C, 3)) * [.10, .16, .28], .85 * A.smoothstep(.97, .12, r) ** 1.35

def cell(i):
    t = time.time()
    if i in (13, 14, 15): rgb, a = {13: flake, 14: glow, 15: shadow}[i]()
    else:
        rgb, a = (puff if i < 6 else spray if i < 10 else flying)(i); k = a > .15; g = np.quantile(rgb[k].mean(1), .93) if k.any() else 1; rgb = np.clip(rgb / g * .94, 0, None); rgb = np.where(rgb > .8, .8 + .2 * np.tanh((rgb - .8) / .2), rgb); rgb = rgb ** (1 / 2.2)      # brightest snow just under white
        x, y, r = radial(); e = np.maximum(np.abs(x), np.abs(y)); a = np.clip(a * 1.06 - .012, 0, 1) * A.smoothstep(1, .93, e); w = np.exp(-((1 - np.clip(a / .10, 0, 1)) * 3) ** 2)[..., None]; mean = (rgb * a[..., None]).sum((0, 1)) / a.sum(); rgb = np.maximum(rgb * w + np.maximum(mean, .86) * (1 - w), [.60, .68, .80])      # thin edges take the mean colour, so nothing rings dark
    out = np.round(np.clip(np.dstack([rgb, a]), 0, 1) * 255).astype(np.uint8); np.save(f'{OUT}/cell_{i}.npy', out); print(f'cell {i:2d}  {time.time() - t:5.1f} s  covers {(out[..., 3] > 12).mean():.2f}  mean alpha {out[..., 3].mean() / 255:.2f}', flush=True)

def finish(files=True, pack=True):
    at = np.zeros((4 * C, 4 * C, 4), np.uint8); at[..., :3] = 240
    for i in range(16):
        if os.path.exists(f'{OUT}/cell_{i}.npy'): at[i // 4 * C:(i // 4 + 1) * C, i % 4 * C:(i % 4 + 1) * C] = np.load(f'{OUT}/cell_{i}.npy')
        s = A.B(f'Snow_{i}', ao=0); u0, v0, e = (i % 4) / 4, (i // 4) / 4, 1.5 / (4 * C); s.add([(-.5, 0, -.5), (.5, 0, -.5), (.5, 0, .5), (-.5, 0, .5)], [(0, 1, 2, 3)], (255, 255, 255), 'SmoothPlastic', uv=[(u0 + e, v0 + .25 - e), (u0 + .25 - e, v0 + .25 - e), (u0 + .25 - e, v0 + e), (u0 + e, v0 + e)], tex='snow', alpha=1, two=1); A.bake(s)
    np.save(f'{A.CACHE}/tex_snow.npy', at)
    if pack: A.pack(files)

if __name__ == '__main__':
    for i in [int(x) for x in sys.argv[1:] if x.isdigit()] or range(16): cell(i)
    finish('--no-files' not in sys.argv, '--no-pack' not in sys.argv)
