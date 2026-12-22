"""Cinematic Blender still of a finished mountain, from the same data the game gets.
render_preview.py <id> "x,height,z,tx,ty,tz,fov" out.png [width height samples] [--trail N:metres back view]
"""
import bpy, json, math, os, sys
import numpy as np
from mathutils import Matrix, Vector
from geo import D
HALF = 2560; SHOW0, SHOW1 = .93, 2.87
def mesh(name, V, F, uv=None, N=None, mat=None):
    me = bpy.data.meshes.new(name); me.vertices.add(len(V)); me.vertices.foreach_set('co', np.c_[V[:, 0], -V[:, 2], V[:, 1]].astype(np.float32).ravel()); s = F.shape[1]
    me.loops.add(F.size); me.loops.foreach_set('vertex_index', F.astype(np.int32).ravel()); me.polygons.add(len(F)); me.polygons.foreach_set('loop_start', np.arange(0, F.size, s, dtype=np.int32)); me.update(calc_edges=True); me.polygons.foreach_set('use_smooth', np.ones(len(F), bool))
    if uv is not None: u = me.uv_layers.new(name='UV'); q = uv if len(uv) == F.size else uv[F.ravel()]; u.data.foreach_set('uv', np.c_[q[:, 0], 1 - q[:, 1]].astype(np.float32).ravel())
    if N is not None: me.normals_split_custom_set_from_vertices(np.c_[N[:, 0], -N[:, 2], N[:, 1]].tolist())
    if mat: me.materials.append(mat)
    o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o); return o
def image(name, a):
    h, w = a.shape[:2]; im = bpy.data.images.new(name, w, h, alpha=True); a = a.astype(np.float32) / 255; a = a if a.shape[2] == 4 else np.concatenate([a, np.ones((h, w, 1), np.float32)], -1); im.pixels.foreach_set(a[::-1].ravel()); im.pack(); return im
def material(name, tex=None, col=(.9, .93, .97), rough=.7, alpha=False, bump=None):
    m = bpy.data.materials.new(name); m.use_nodes = True; t = m.node_tree; b = t.nodes['Principled BSDF']; b.inputs['Roughness'].default_value = rough; b.inputs['Base Color'].default_value = (*col, 1); b.inputs['Specular IOR Level'].default_value = .3
    if tex is not None:
        x = t.nodes.new('ShaderNodeTexImage'); x.image = tex; x.extension = 'EXTEND'; t.links.new(x.outputs[0], b.inputs['Base Color'])
        if alpha: t.links.new(x.outputs[1], b.inputs['Alpha'])
    if bump:
        c = t.nodes.new('ShaderNodeTexCoord'); prev = None
        for scale, dist in bump: n = t.nodes.new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = scale; n.inputs['Detail'].default_value = 6; u = t.nodes.new('ShaderNodeBump'); u.inputs['Distance'].default_value = dist; u.inputs['Strength'].default_value = .5; t.links.new(c.outputs['Object'], n.inputs['Vector']); t.links.new(n.outputs[0], u.inputs['Height']); prev and t.links.new(prev.outputs[0], u.inputs['Normal']); prev = u
        t.links.new(prev.outputs[0], b.inputs['Normal'])
    return m
def ground_material():
    """Snow and rock blended by slope and noise, so nothing follows the height grid."""
    m = material('ground', bump=((.05, 1.6), (.35, .25), (4, .02))); t = m.node_tree; L = t.links; b = t.nodes['Principled BSDF']; at = t.nodes.new('ShaderNodeAttribute'); at.attribute_name = 'rock'; c = t.nodes.new('ShaderNodeTexCoord')
    def noise(scale, detail=8, stretch=None):
        n = t.nodes.new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = scale; n.inputs['Detail'].default_value = detail
        if stretch: p = t.nodes.new('ShaderNodeMapping'); p.inputs['Scale'].default_value = stretch; L.new(c.outputs['Object'], p.inputs[0]); L.new(p.outputs[0], n.inputs['Vector'])
        else: L.new(c.outputs['Object'], n.inputs['Vector'])
        return n.outputs[0]
    def math_(op, x, y): n = t.nodes.new('ShaderNodeMath'); n.operation = op; [L.new(v, n.inputs[i]) if hasattr(v, 'links') else setattr(n.inputs[i], 'default_value', v) for i, v in enumerate((x, y))]; return n.outputs[0]
    g = t.nodes.new('ShaderNodeNewGeometry'); sx = t.nodes.new('ShaderNodeSeparateXYZ'); L.new(g.outputs['Normal'], sx.inputs[0])
    w = math_('ADD', math_('MULTIPLY', at.outputs['Fac'], 1.3), math_('MULTIPLY', math_('SUBTRACT', noise(.07), .5), 2.2)); w = math_('SUBTRACT', w, math_('MULTIPLY', math_('SUBTRACT', sx.outputs[2], .62), 1.6)); r = t.nodes.new('ShaderNodeMapRange'); r.inputs[1].default_value = .5; r.inputs[2].default_value = .62; L.new(w, r.inputs[0])
    ramp = t.nodes.new('ShaderNodeValToRGB'); ramp.color_ramp.elements[0].position = .3; ramp.color_ramp.elements[0].color = (.05, .045, .042, 1); ramp.color_ramp.elements[1].position = .7; ramp.color_ramp.elements[1].color = (.27, .24, .215, 1); L.new(noise(.16, 10, (1, 1, 3.2)), ramp.inputs[0])
    mx = t.nodes.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.inputs[6].default_value = (.9, .93, .97, 1); L.new(r.outputs[0], mx.inputs[0]); L.new(ramp.outputs[0], mx.inputs[7]); L.new(mx.outputs[2], b.inputs['Base Color']); return m
def sector_uv(P, F):
    c = P[F].mean(1); ax, az = np.abs(c[:, 0]), np.abs(c[:, 2]); s = np.where(ax >= az, np.where(c[:, 0] > 0, 0, 2), np.where(c[:, 2] > 0, 1, 3)); T = P[F]; out = np.zeros((len(F), 3, 2))
    for k, (sx, sz) in enumerate(((1, 0), (0, 1), (-1, 0), (0, -1))):
        q = T[s == k]; W = q[..., 0] * sx + q[..., 2] * sz; U = q[..., 2] * sx / W if sx else -q[..., 0] * sz / W   # same layout as build_outer()
        out[s == k] = np.stack([U / 2.08 + .5, (W / HALF - SHOW0) / (SHOW1 - SHOW0)], -1)
    return s, out
MIX = dict(deervalley=dict(Aspen=3, SpruceA=3, SpruceB=2, SpruceC=2, SpruceBaby=1), niseko=dict(Birch=6, Ghost=2, SpruceA=1), whistler=dict(SpruceDark=4, SpruceC=3, Ghost=1, SpruceBaby=1), jackson=dict(SpruceA=2, SpruceC=3, SpruceDark=2, Aspen=1))
def setup(mid, el=30, haze=1.0):
    d = np.load(f'{D}/built_{mid}.npz'); meta = json.loads(str(d['meta'])); bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; H = d['H']; n = len(H); a = -HALF + 8 * np.arange(n); X, Z = np.meshgrid(a, a)
    i = np.arange(n - 1); I, J = np.meshgrid(i, i, indexing='ij'); k = (I * n + J).ravel(); m = d['mat'][:-1, :-1].ravel(); keep = d['corr'][:-1, :-1].ravel(); V = np.c_[X.ravel(), H.ravel(), Z.ravel()]
    from scipy.ndimage import gaussian_filter
    q = k[keep]; o = mesh('play', V, np.c_[q, q + n, q + n + 1, q + 1], mat=ground_material()); at = o.data.attributes.new('rock', 'FLOAT', 'POINT'); at.data.foreach_set('value', gaussian_filter((d['mat'] == 2).astype(np.float32), .8).ravel())
    P = d['iv']; mesh('inner', P, d['if_'], np.c_[P[:, 0], P[:, 2]] / 5120 + .5, d['in_'], material('inner', image('inner', d['itex']), rough=.9))
    P, F = d['ov'], d['of']; s, uv = sector_uv(P, F)
    for q in range(4): g = F[s == q]; u, inv = np.unique(g, return_inverse=True); mesh(f'outer{q}', P[u], inv.reshape(-1, 3), uv[s == q].reshape(-1, 2), d['on'][u], material(f'outer{q}', image(f'outer{q}', d['otex'][q]), rough=.9))
    t = np.load(f'{D}/trees.npz'); tm = material('trees', image('trees', t['atlas']), alpha=True, rough=.8); src = {}
    for sp in json.loads(str(t['head']))['species']: o = mesh(sp, t[f'{sp}_v'], t[f'{sp}_f'].astype(np.int32), t[f'{sp}_u'], t[f'{sp}_n'], tm); src[sp] = o.data; bpy.data.objects.remove(o)
    mix = MIX.get(mid, dict(SpruceA=3, SpruceB=3, SpruceDark=2, SpruceC=1, Larch=2, SpruceBaby=1)); names = [q for q, w in mix.items() for _ in range(w)]
    for x, y, z, sz, r, f in d['trees']: o = bpy.data.objects.new('t', src[names[int(f * len(names)) % len(names)]]); sc.collection.objects.link(o); o.matrix_world = Matrix.Translation((x, -z, y - .4)) @ Matrix.Rotation(r / 256 * 2 * math.pi, 4, 'Z') @ Matrix.Scale(sz, 4)
    az = math.radians(meta['sun'][0]); e = math.radians(el); sd = Vector((math.sin(az) * math.cos(e), math.cos(az) * math.cos(e), math.sin(e))); l = bpy.data.lights.new('sun', 'SUN'); l.energy = 4.2; l.angle = .009; l.color = (1, .9, .76); o = bpy.data.objects.new('sun', l); sc.collection.objects.link(o); o.rotation_euler = sd.to_track_quat('Z', 'Y').to_euler()
    w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True; nt = w.node_tree; bg = nt.nodes['Background']; c = nt.nodes.new('ShaderNodeTexCoord'); sx = nt.nodes.new('ShaderNodeSeparateXYZ'); r = nt.nodes.new('ShaderNodeValToRGB'); nt.links.new(c.outputs['Generated'], sx.inputs[0]); nt.links.new(sx.outputs[2], r.inputs[0]); nt.links.new(r.outputs[0], bg.inputs[0])
    e = r.color_ramp.elements; e[0].position = 0; e[0].color = (.72, .78, .88, 1); e[1].position = .75; e[1].color = (.05, .14, .42, 1); q = e.new(.18); q.color = (.36, .52, .82, 1); bg.inputs[1].default_value = .85
    # aerial haze: mist pass mixed over the picture afterwards
    sc.view_layers[0].use_pass_mist = True; w.mist_settings.start = 300; w.mist_settings.depth = 15000 / max(haze, .01); w.mist_settings.falloff = 'LINEAR'
    return sc, d, meta, sd
MATS = dict(Metal=(.25, .9), Glass=(.05, 0), SmoothPlastic=(.35, 0), Fabric=(.85, 0), Leather=(.55, 0), Snow=(.7, 0), Neon=(.5, 0))
class Props:
    """Everything build_assets.py exported, ready to be placed with a Roblox CFrame (12 numbers: position, then the 3 x 3 rotation by rows)."""
    def __init__(s):
        d = np.load(f'{D}/props.npz'); s.head = json.loads(str(d['head']))['assets']; s.blob = d['blob'].tobytes(); s.tex = {k[4:]: image(k, d[k]) for k in d.files if k.startswith('tex_')}; s.done = {}
    def part(s, name, i, tint=None, accent=None):
        p = s.head[name][i]; tint = accent if p.get('tint') == 2 else tint; key = (name, i, tint)
        if key in s.done: return s.done[key]
        o, n, t = p['o'], p['nv'], p['nt']; g = lambda ty, c: np.frombuffer(s.blob, ty, c, o)
        V = g('<u2', n * 3).reshape(-1, 3) / 65535 * np.array(p['sz']) + p['lo']; o += n * 6; N = g('i1', n * 3).reshape(-1, 3) / 127; o += n * 3; U = g('<u2', n * 2).reshape(-1, 2) / 65535 * np.array(p['uv'][2:]) + p['uv'][:2]; o += n * 4; C = g('u1', n * 3).reshape(-1, 3) / 255; o += n * 3; F = g('<u2', t * 3).reshape(-1, 3).astype(np.int32)
        m = bpy.data.materials.new(str(key)); m.use_nodes = True; nt = m.node_tree; b = nt.nodes['Principled BSDF']; ro, me = MATS.get(p['m'], (.8, 0)); b.inputs['Roughness'].default_value = ro * (1 - .7 * p.get('refl', 0)); b.inputs['Metallic'].default_value = me; a = nt.nodes.new('ShaderNodeVertexColor'); a.layer_name = 'Col'; src = a.outputs[0]
        if p.get('tex'):
            x = nt.nodes.new('ShaderNodeTexImage'); x.image = s.tex[p['tex']]; mx = nt.nodes.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.blend_type = 'MULTIPLY'; mx.inputs[0].default_value = 1; nt.links.new(x.outputs[0], mx.inputs[6]); nt.links.new(src, mx.inputs[7]); src = mx.outputs[2]; s.alpha = x.outputs[1]
            if p.get('alpha'): nt.links.new(x.outputs[1], b.inputs['Alpha'])
        if tint and p.get('tint'): mx = nt.nodes.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.blend_type = 'MULTIPLY'; mx.inputs[0].default_value = 1; nt.links.new(src, mx.inputs[6]); mx.inputs[7].default_value = (*[q ** 2.2 for q in tint], 1); src = mx.outputs[2]
        nt.links.new(src, b.inputs['Base Color']); ob = mesh(f'{name}_{i}', V, F, U, N, m); c = ob.data.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT'); c.data.foreach_set('color', np.c_[C ** 2.2, np.ones(n)].astype(np.float32).ravel()); s.done[key] = ob.data; bpy.data.objects.remove(ob); return s.done[key]
    def place(s, name, cf, tint=None, size=1, offset=(0, 0, 0), accent=None):
        p = np.array(cf[:3]) + offset; R = np.array(cf[3:]).reshape(3, 3) * size; B = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]]); M = np.eye(4); M[:3, :3] = B @ R @ B.T; M[:3, 3] = B @ p     # Roblox axes -> Blender axes
        for i in range(len(s.head[name])): o = bpy.data.objects.new(name, s.part(name, i, tint, accent)); bpy.context.scene.collection.objects.link(o); o.matrix_world = Matrix(M.tolist())
def ground(H, x, z): return float(H[int(np.clip((z + HALF) / 8 + .5, 0, 640)), int(np.clip((x + HALF) / 8 + .5, 0, 640))])
def shoot(sc, eye, target, fov, out, w=1280, h=720, samples=48, dof=None):
    c = bpy.data.cameras.new('c'); c.angle = math.radians(fov); c.clip_end = 40000; o = bpy.data.objects.new('c', c); sc.collection.objects.link(o); sc.camera = o; b = lambda v: Vector((v[0], -v[2], v[1])); o.location = b(eye); o.rotation_euler = (b(target) - b(eye)).to_track_quat('-Z', 'Y').to_euler()
    if dof: c.dof.use_dof = True; c.dof.focus_distance = dof[0]; c.dof.aperture_fstop = dof[1]
    sc.render.engine = 'CYCLES'; sc.cycles.samples = samples; sc.cycles.use_denoising = 'DENOISE' in os.environ; sc.cycles.max_bounces = 4; sc.cycles.transparent_max_bounces = int(os.environ.get('CLEAR', 16)); sc.render.threads_mode = 'FIXED'; sc.render.threads = int(os.environ.get('THREADS', 3)); sc.render.resolution_x, sc.render.resolution_y = w, h
    sc.view_settings.view_transform = 'Standard'; sc.render.image_settings.media_type = 'MULTI_LAYER_IMAGE'; sc.render.image_settings.file_format = 'OPEN_EXR_MULTILAYER'; sc.render.image_settings.color_mode = 'RGBA'; f = f'{D}/_pv{os.getpid()}.exr'; sc.render.filepath = f; bpy.ops.render.render(write_still=True)
    import OpenEXR
    with OpenEXR.File(f, separate_channels=True) as e:
        ch = {k: v for p in e.parts for k, v in p.channels.items()}; g = lambda q: next(np.asarray(v.pixels, np.float32) for k, v in ch.items() if k.endswith(q)); rgb = np.stack([g('Combined.R'), g('Combined.G'), g('Combined.B')], -1); mist = g('Mist.Z')
    os.remove(f); finish_png(np.nan_to_num(rgb) * float(os.environ.get('EXPOSE', 1)), mist, out)
def finish_png(rgb, mist, out, sun_dir=None):
    from PIL import Image; from scipy.ndimage import gaussian_filter
    k = np.clip(mist, 0, 1)[..., None] ** .85 * .5; c = rgb * (1 - k) + np.array([.52, .68, .95]) * k; hot = np.maximum(c - .92, 0); glow = np.stack([gaussian_filter(hot[..., i], 18) + .5 * gaussian_filter(hot[..., i], 60) for i in range(3)], -1); c = c * .92 + glow * .5
    c = (c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14); c = np.clip(c, 0, 1) ** (1 / 2.2); hh, ww = c.shape[:2]; y, x = np.mgrid[-1:1:hh * 1j, -1:1:ww * 1j]; c *= (1 - .16 * np.clip(x * x + y * y - .5, 0, 2))[..., None]; Image.fromarray((np.clip(c, 0, 1) * 255 + .5).astype(np.uint8)).save(out)

if __name__ == '__main__':
    mid, view, out = sys.argv[1:4]; w, h, n = (int(q) for q in (sys.argv[4:7] + ['1280', '720', '40'][len(sys.argv[4:7]):])); sc, d, meta, sd = setup(mid)
    if view.startswith('trail'):                              # trail:<number>:<point>:<back>:<up>:<look ahead>:<fov>
        _, t, i, back, up, ahead, fov = (float(q) if j else q for j, q in enumerate(view.split(':'))); p = meta['trails'][int(t)]['pts']; i = int(i); a = np.array(p[i]); q = np.array(p[min(len(p) - 1, i + int(ahead))]); dr = (q - a) * [1, 0, 1]; dr /= np.linalg.norm(dr); e = a - dr * back; e[1] = max(ground(d['H'], e[0], e[2]), a[1]) + up; print(meta['trails'][int(t)]['name']); shoot(sc, e, q + [0, up * .3, 0], fov, out, w, h, n)
    else: x, y, z, tx, ty, tz, fov = map(float, view.split(',')); shoot(sc, np.array([x, ground(d['H'], x, z) + y if max(abs(x), abs(z)) < HALF else y, z]), np.array([tx, ty, tz]), fov, out, w, h, n)
