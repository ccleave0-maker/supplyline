"""Put a rider, poles, skis and the snow spray (dumped from the game's own Luau code) on the real mountain and shoot a still.
render_hero.py <dump.json> <out.png> [width height samples] [jacket hex] [pants hex] [gear] """
import json, os, sys
os.environ.setdefault('CLEAR', '96'); os.environ.setdefault('EXPOSE', '.72')
import numpy as np, bpy
from render_preview import *
def hexc(s): return tuple(int(s[i:i + 2], 16) / 255 for i in (0, 2, 4))
def card_mat(props, a, cell):
    m = bpy.data.materials.new('card'); m.use_nodes = True; t = m.node_tree; L = t.links; out = t.nodes['Material Output']; t.nodes.remove(t.nodes['Principled BSDF']); x = t.nodes.new('ShaderNodeTexImage'); x.image = props.tex['snow']; d = t.nodes.new('ShaderNodeBsdfDiffuse'); d.inputs[0].default_value = (1, 1, 1, 1); tl = t.nodes.new('ShaderNodeBsdfTranslucent'); tl.inputs[0].default_value = (1, 1, 1, 1)
    e = t.nodes.new('ShaderNodeEmission'); e.inputs[0].default_value = (.8, .88, 1, 1); e.inputs[1].default_value = .3; s = t.nodes.new('ShaderNodeMixShader'); s.inputs[0].default_value = .5; s2 = t.nodes.new('ShaderNodeAddShader'); L.new(d.outputs[0], s.inputs[1]); L.new(tl.outputs[0], s.inputs[2]); L.new(s.outputs[0], s2.inputs[0]); L.new(e.outputs[0], s2.inputs[1])
    tr = t.nodes.new('ShaderNodeBsdfTransparent'); mx = t.nodes.new('ShaderNodeMixShader'); mu = t.nodes.new('ShaderNodeMath'); mu.operation = 'MULTIPLY'; mu.inputs[1].default_value = a; L.new(x.outputs[0], d.inputs[0]); L.new(x.outputs[0], tl.inputs[0]); L.new(x.outputs[1], mu.inputs[0]); L.new(mu.outputs[0], mx.inputs[0]); L.new(tr.outputs[0], mx.inputs[1]); L.new(s2.outputs[0], mx.inputs[2]); L.new(mx.outputs[0], out.inputs[0]); return m
def add_dump(sc, d, props, jacket, pants, accent, gear, helmet='Helmet_2', goggles='Goggles_2'):
    for k, r in d['rider'].items():
        n = r['model']; n = gear if n == 'Gear' else n
        if n not in props.head: print('missing', n); continue
        props.place(n, r['cf'], pants if n in ('Rider_Pelvis', 'Rider_Thigh', 'Rider_Shin') else jacket if n.startswith('Rider_') else None, accent=accent)
        if n == 'Rider_Head': props.place(helmet, r['cf'], accent); props.place(goggles, r['cf'], (.95, .5, .12))
    if 'snow' not in props.tex: return
    for i, c in enumerate(d['cards']):
        if c['a'] < .02: continue
        q = c['cell']; cf = c['cf']; R = np.array(cf[3:]).reshape(3, 3); x, y = np.meshgrid([-.5, .5], [.5, -.5]); P = np.array(cf[:3]) + (np.c_[x.ravel() * c['w'], y.ravel() * c['h'], np.zeros(4)] @ R.T); u = np.array([[q % 4, q // 4], [q % 4 + 1, q // 4], [q % 4, q // 4 + 1], [q % 4 + 1, q // 4 + 1]]) / 4
        o = mesh('card', P, np.array([[0, 2, 3], [0, 3, 1]]), u, None, card_mat(props, c['a'], q)); o.visible_shadow = c['a'] > .3
def snowfall(eye, fwd, n=420, seed=3):
    r = np.random.default_rng(seed); m = bpy.data.materials.new('flake'); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF']; b.inputs['Base Color'].default_value = (1, 1, 1, 1); b.inputs['Emission Color'].default_value = (1, 1, 1, 1); b.inputs['Emission Strength'].default_value = .5
    import bmesh; bm = bmesh.new(); bmesh.ops.create_icosphere(bm, subdivisions=1, radius=1); ball = np.array([v.co[:] for v in bm.verts]); bm.verts.index_update(); tri = np.array([[v.index for v in f.verts] for f in bm.faces]); bm.free(); V, F = [], []
    for i in range(n): dist = r.uniform(9, 80); p = eye + fwd * dist + r.normal(0, .42 * dist, 3); V.append(ball * r.uniform(.022, .045) + p); F.append(tri + len(ball) * i)
    mesh('flakes', np.vstack(V), np.vstack(F), mat=m)
if __name__ == '__main__':
    d = json.load(open(sys.argv[1])); out = sys.argv[2]; a = sys.argv[3:]; w, h, n = (int(v) for v in (a[:3] + ['1280', '720', '48'][len(a[:3]):])); jk, pn, gear = (a[3:6] + ['d8442a', '23262e', 'Ski_5'][len(a[3:6]):]); sc, _, meta, sd = setup(d['id']); props = Props(); add_dump(sc, d, props, hexc(jk), hexc(pn), (.92, .92, .94), gear)
    c = np.array(d['camera']); R = c[3:].reshape(3, 3); f = -R[:, 2]; snowfall(c[:3], f); dist = float(np.linalg.norm(np.array(d['pos']) - c[:3])); shoot(sc, c[:3], c[:3] + f * 50, d['fov'] * w / h * .92 if d['fov'] * w / h < 110 else 95, out, w, h, n, dof=(dist, 1.2))
