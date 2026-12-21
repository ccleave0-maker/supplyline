"""Shared Blender modelling kit. 1 Blender unit = 1 Roblox stud.
Blender: +Y forward, +Z up. Export converts to Roblox: (x, y, z) -> (x, z, -y)."""
import bpy, bmesh, math, random, os
import numpy as np
from mathutils import Vector, Matrix, noise, Euler
from mathutils.bvhtree import BVHTree

OUT = os.environ.get("MESH_OUT", "/tmp/meshes")
os.makedirs(OUT, exist_ok=True)

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)

def link(me, name):
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob

def apply_mods(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    ob.modifiers.clear()
    old = ob.data
    ob.data = me
    bpy.data.meshes.remove(old)

# ---------------------------------------------------------------- organic
def tube(bm, pts, seg=12):
    """Tapered tube through [(vec, radius or (rx, ry))], closed with round caps."""
    pts = [(Vector(p), (r if isinstance(r, tuple) else (r, r))) for p, r in pts]
    rings = []
    up = None
    for i, (p, r) in enumerate(pts):
        a = pts[max(i - 1, 0)][0]; b = pts[min(i + 1, len(pts) - 1)][0]
        d = (b - a).normalized() if (b - a).length > 1e-6 else Vector((0, 0, 1))
        if up is None:
            up = Vector((1, 0, 0)) if abs(d.x) < 0.9 else Vector((0, 1, 0))
        x = (up - d * up.dot(d)).normalized(); y = d.cross(x); up = x
        rings.append([bm.verts.new(p + x * math.cos(t) * r[0] + y * math.sin(t) * r[1])
                      for t in [2 * math.pi * k / seg for k in range(seg)]])
    for a, b in zip(rings, rings[1:]):
        for k in range(seg):
            bm.faces.new((a[k], a[(k + 1) % seg], b[(k + 1) % seg], b[k]))
    d0 = (pts[0][0] - pts[1][0]).normalized() * min(pts[0][1]) * 0.6
    d1 = (pts[-1][0] - pts[-2][0]).normalized() * min(pts[-1][1]) * 0.6
    c0 = bm.verts.new(pts[0][0] + d0); c1 = bm.verts.new(pts[-1][0] + d1)
    for k in range(seg):
        bm.faces.new((rings[0][(k + 1) % seg], rings[0][k], c0))
        bm.faces.new((rings[-1][k], rings[-1][(k + 1) % seg], c1))

def ball(bm, c, r, rot=None, u=16, v=10):
    r = r if isinstance(r, (tuple, list)) else (r, r, r)
    m = Matrix.Translation(Vector(c)) @ (rot.to_matrix().to_4x4() if rot else Matrix()) @ Matrix.Diagonal((*r, 1))
    bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=1, matrix=m)

def smooth_curve(pts, n=6):
    """Catmull-Rom resample of [(vec, r)]."""
    P = [Vector(p) for p, _ in pts]; R = [r if isinstance(r, tuple) else (r, r) for _, r in pts]
    out = []
    for i in range(len(P) - 1):
        p0, p1, p2, p3 = P[max(i - 1, 0)], P[i], P[i + 1], P[min(i + 2, len(P) - 1)]
        for k in range(n):
            t = k / n
            q = 0.5 * ((2 * p1) + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3)
            a, b = R[i], R[i + 1]
            r = tuple(x + (y - x) * t for x, y in zip(a, b))
            out.append((q, r))
    out.append((P[-1], R[-1]))
    return out

def sculpt(build, voxel=0.08, smooth=6, tris=2000, displace=None, name="s"):
    """build(bm) adds overlapping volumes; fuse with voxel remesh, relax, displace, decimate."""
    bm = bmesh.new(); build(bm)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = link(me, name)
    m = ob.modifiers.new("r", "REMESH"); m.mode = "VOXEL"; m.voxel_size = voxel; m.adaptivity = 0
    if smooth:
        s = ob.modifiers.new("s", "SMOOTH"); s.iterations = smooth; s.factor = 0.5
    apply_mods(ob)
    if displace:
        me = ob.data
        nrm = [v.normal.copy() for v in me.vertices]
        for v, n in zip(me.vertices, nrm):
            v.co += n * displace(v.co, n)
        me.update()
    n = len(ob.data.polygons) * 2
    if n > tris:
        d = ob.modifiers.new("d", "DECIMATE"); d.ratio = tris / n
        apply_mods(ob)
    ob.data.shade_smooth()
    return ob

def ridged(p, scale=(1, 1, 1), octs=3):
    v = 0; a = 0.5; q = Vector((p[0] * scale[0], p[1] * scale[1], p[2] * scale[2]))
    for _ in range(octs):
        v += a * (1 - abs(noise.noise(q)) * 2); q = q * 2.03; a *= 0.5
    return v

def fbm(p, s=1.0, octs=4):
    return noise.fractal(Vector(p) * s, 1.0, 2.0, octs)

# ---------------------------------------------------------------- hard surface
class Builder:
    """Collects coloured primitives into one flat-shaded mesh, and matching colliders."""
    def __init__(self, seed=1):
        self.v = []; self.f = []; self.c = []; self.sm = []; self.col = []
        self.rng = random.Random(seed)
    def add(self, verts, faces, color, smooth=False):
        o = len(self.v); self.v += [Vector(p) for p in verts]
        for f in faces:
            self.f.append([o + i for i in f]); self.c.append(color); self.sm.append(smooth)
    def box(self, c, s, color, rot=(0, 0, 0), bevel=0.0, jitter=0.0, collide=False, taper=None):
        x, y, z = s[0] / 2, s[1] / 2, s[2] / 2
        R = Euler(rot).to_matrix(); c = Vector(c)
        if jitter:
            j = lambda: self.rng.uniform(-jitter, jitter)
            f = 1 + self.rng.uniform(-0.24, 0.2); color = tuple(max(0, min(1, k * f)) for k in color)
        else:
            j = lambda: 0
        if bevel and min(x, y, z) > bevel * 1.5:
            b = bevel; vs = []; fs = []; idx = {}
            for sx in (-1, 1):
                for sy in (-1, 1):
                    for sz in (-1, 1):
                        for a in range(3):
                            p = [sx * (x - b), sy * (y - b), sz * (z - b)]
                            p[a] = (sx * x, sy * y, sz * z)[a]
                            idx[(sx, sy, sz, a)] = len(vs); vs.append(Vector(p))
            for a in range(3):
                o1, o2 = [k for k in range(3) if k != a]
                for s1 in (-1, 1):
                    q = []
                    for u, w in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                        k = [0, 0, 0]; k[a] = s1; k[o1] = u; k[o2] = w; q.append(idx[(*k, a)])
                    fs.append(q)
                    # edge along axis a
                for u in (-1, 1):
                    for w in (-1, 1):
                        k = [0, 0, 0]; k[o1] = u; k[o2] = w
                        k0 = k[:]; k0[a] = -1; k1 = k[:]; k1[a] = 1
                        fs.append([idx[(*k0, o1)], idx[(*k1, o1)], idx[(*k1, o2)], idx[(*k0, o2)]])
            for sx in (-1, 1):
                for sy in (-1, 1):
                    for sz in (-1, 1):
                        fs.append([idx[(sx, sy, sz, a)] for a in range(3)])
            # orient outward
            out = []
            for q in fs:
                p = [vs[i] for i in q]; n = (p[1] - p[0]).cross(p[2] - p[0])
                out.append(q if n.dot(sum(p, Vector())) > 0 else q[::-1])
            self.add([c + R @ p for p in vs], out, color)
        else:
            t = taper or (1, 1)
            vs = [Vector((sx * x * (t[0] if sz > 0 else 1) + j(), sy * y * (t[1] if sz > 0 else 1) + j(), sz * z + j()))
                  for sz in (-1, 1) for sy in (-1, 1) for sx in (-1, 1)]
            fs = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
            self.add([c + R @ p for p in vs], fs, color)
        if collide:
            self.collider(c, s, rot)
    def collider(self, c, s, rot=(0, 0, 0)):
        R = Euler(rot).to_matrix(); q = (Matrix(((1, 0, 0), (0, 0, 1), (0, -1, 0))) @ R @ Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))).to_quaternion()
        self.col.append([round(k, 3) for k in (c[0], c[2], -c[1], s[0], s[2], s[1])] + [round(k, 5) for k in (q.x, q.y, q.z, q.w)])
    def cyl(self, a, b, r, color, r2=None, seg=16, cap=True, smooth=True, inner=None):
        a, b = Vector(a), Vector(b); r2 = r if r2 is None else r2
        d = (b - a).normalized(); x = d.orthogonal().normalized(); y = d.cross(x)
        ring = lambda c, q: [c + (x * math.cos(t) + y * math.sin(t)) * q for t in [2 * math.pi * k / seg for k in range(seg)]]
        side = [(k, (k + 1) % seg, seg + (k + 1) % seg, seg + k) for k in range(seg)]
        self.add(ring(a, r) + ring(b, r2), side, color, smooth)
        if inner:
            i2 = inner * r2 / r
            self.add(ring(a, inner) + ring(b, i2), [f[::-1] for f in side], color, smooth)
            for c, o, i, fl in ((a, r, inner, True), (b, r2, i2, False)):
                fs = [(k, (k + 1) % seg, seg + (k + 1) % seg, seg + k) for k in range(seg)]
                self.add(ring(c, o) + ring(c, i), [f[::-1] if fl else f for f in fs] if False else ([f if not fl else f[::-1] for f in fs]), color)
        elif cap:
            self.add(ring(a, r), [tuple(range(seg))[::-1]], color); self.add(ring(b, r2), [tuple(range(seg))], color)
    def lathe(self, prof, color, center=(0, 0, 0), axis="Z", seg=24, smooth=True):
        """prof: [(radius, height, color?)]"""
        c = Vector(center); n = len(prof)
        def pt(r, h, t):
            u, w = r * math.cos(t), r * math.sin(t)
            return c + (Vector((u, w, h)) if axis == "Z" else Vector((h, u, w)) if axis == "X" else Vector((w, h, u)))
        for i in range(n - 1):
            p, q = prof[i], prof[i + 1]
            vs = [pt(p[0], p[1], 2 * math.pi * k / seg) for k in range(seg)] + [pt(q[0], q[1], 2 * math.pi * k / seg) for k in range(seg)]
            self.add(vs, [(k, (k + 1) % seg, seg + (k + 1) % seg, seg + k) for k in range(seg)], (q[2] if len(q) > 2 else color), smooth)
    def poly(self, pts, color, two=False):
        self.add(pts, [tuple(range(len(pts)))], color)
        if two: self.add(pts, [tuple(range(len(pts)))[::-1]], color)
    def prism(self, prof, x0, x1, color, axis="X", smooth=False):
        """Extrude a 2D outline [(a,b)] along an axis. X: (y,z); Y: (x,z)."""
        f = (lambda e, p: (e, p[0], p[1])) if axis == "X" else (lambda e, p: (p[0], e, p[1])) if axis == "Y" else (lambda e, p: (p[0], p[1], e))
        n = len(prof); vs = [f(x0, p) for p in prof] + [f(x1, p) for p in prof]
        fs = [(k, (k + 1) % n, n + (k + 1) % n, n + k) for k in range(n)]
        caps = [tuple(range(n))[::-1], tuple(range(n, 2 * n))]
        vol = 0; V = [Vector(p) for p in vs]
        for q in fs + caps:
            for i in range(1, len(q) - 1): vol += V[q[0]].dot(V[q[i]].cross(V[q[i + 1]]))
        if vol < 0: fs = [q[::-1] for q in fs]; caps = [q[::-1] for q in caps]
        self.add(vs, fs, color, smooth); self.add(vs, caps, color)
    def split(self, size):
        """cut long flat quads into clean strips, so painted shading never fans out from the corners"""
        F, C, M = [], [], []
        for f, c, sm in zip(self.f, self.c, self.sm):
            if len(f) == 4 and not sm:
                a, b, d, e = (self.v[i] for i in f); nu = max(1, math.ceil(max((b - a).length, (d - e).length) / size - .01)); nv = max(1, math.ceil(max((e - a).length, (d - b).length) / size - .01))
                if nu * nv > 1:
                    o = len(self.v); self.v += [a.lerp(b, i / nu).lerp(e.lerp(d, i / nu), j / nv) for j in range(nv + 1) for i in range(nu + 1)]; w = nu + 1
                    for j in range(nv):
                        for i in range(nu): F.append([o + j * w + i, o + j * w + i + 1, o + (j + 1) * w + i + 1, o + (j + 1) * w + i]); C.append(c); M.append(sm)
                    continue
            F.append(f); C.append(c); M.append(sm)
        self.f, self.c, self.sm = F, C, M
    def build(self, name, subdivide=0.0, weld=True):
        if subdivide > 0: self.split(subdivide)
        me = bpy.data.meshes.new(name)
        me.from_pydata([tuple(p) for p in self.v], [], self.f)
        at = me.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
        for p, c, s in zip(me.polygons, self.c, self.sm):
            p.use_smooth = s
            for li in p.loop_indices: at.data[li].color = (*c, 1)
        ob = link(me, name)
        if subdivide == -1:
            bm = bmesh.new(); bm.from_mesh(me)
            for _ in range(6):
                es = [e for e in bm.edges if e.calc_length() > subdivide]
                if not es: break
                bmesh.ops.subdivide_edges(bm, edges=es, cuts=1, use_grid_fill=True)
            bmesh.ops.triangulate(bm, faces=bm.faces)
            bm.to_mesh(me); bm.free()
        return ob

# ---------------------------------------------------------------- shading / export
def hemi(n, k, rng):
    out = []
    for _ in range(k):
        while True:
            v = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1)))
            if 0.05 < v.length < 1: break
        v.normalize()
        d = (v + n).normalized() if (v + n).length > 0.01 else n
        out.append(d)
    return out

SNOW = (.74, .78, .84)
def paint(ob, fn=None, ao=0.75, rays=20, dist=2.5, ao_floor=0.2, snow=0.0, sky=True):
    """Bake colour * ambient occlusion into corner colours. fn(pos, normal, ao, base)->rgb
    snow: how thickly it lies on faces that look up; sky: only where nothing covers them"""
    me = ob.data; me.update()
    bvh = BVHTree.FromPolygons([v.co for v in me.vertices], [tuple(p.vertices) for p in me.polygons])
    at = me.color_attributes.get("Col")
    base = None
    if at is None:
        at = me.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
    else:
        base = [tuple(d.color[:3]) for d in at.data]
    rng = random.Random(7); cache = {}
    for p in me.polygons:
        for li in p.loop_indices:
            vi = me.loops[li].vertex_index
            n = me.vertices[vi].normal if p.use_smooth else p.normal
            key = (vi, p.use_smooth or tuple(round(k, 2) for k in n))
            if key not in cache:
                o = me.vertices[vi].co + n * 0.02
                if not p.use_smooth: o = o.lerp(p.center + n * 0.02, 0.06)
                hit = 0
                for d in hemi(n, rays, rng):
                    h = bvh.ray_cast(o, d, dist)
                    if h[0] is not None: hit += 1 - (h[3] / dist) * 0.6
                cache[key] = 1 - hit / rays
            a = cache[key]
            b = base[li] if base else (0.6, 0.6, 0.6)
            c = fn(me.vertices[vi].co, n, a, b) if fn else b
            k = max(ao_floor, 1 - ao * (1 - a))
            c = [max(0, min(1, x * k)) for x in c]
            if snow and n.z > .2:
                sk = ("sky", vi)
                if sk not in cache: cache[sk] = 0 if sky and bvh.ray_cast(me.vertices[vi].co.lerp(p.center, .08) + Vector((0, 0, .06)), Vector((0, 0, 1)), 90)[0] is not None else 1
                q = me.vertices[vi].co; s = cache[sk] * snow * max(0, min(1, (n.z - .2) / .35)) * (.8 + .7 * noise.noise(q * .7) + .35 * noise.noise(q * 2.3))
                f = .88 + .12 * a; c = mix(c, [x * f for x in SNOW], s)
            at.data[li].color = (*c, 1)

def export(ob, name, mirror=False, colliders=None, two_sided=False):
    me = ob.data
    me.calc_loop_triangles()
    at = me.color_attributes["Col"]
    cn = me.corner_normals
    M = {}; P = []; C = []; T = []; N = []
    for t in me.loop_triangles:
        tri = []
        for li in t.loops:
            vi = me.loops[li].vertex_index
            co = me.vertices[vi].co; c = at.data[li].color; n = cn[li].vector
            q = (round(co.x, 4), round(co.y, 4), round(co.z, 4), *(int(round(k * 12)) for k in c[:3]), *(int(round(k * 2.5)) for k in n))
            if q not in M:
                M[q] = len(P); x = -co.x if mirror else co.x
                P.append((x, co.z, -co.y)); C.append(c[:3]); nx = -n.x if mirror else n.x; N.append((nx, n.z, -n.y))
            tri.append(M[q])
        if len(set(tri)) == 3: T.append(tri[::-1] if mirror else tri)
    if two_sided:
        o = len(P); P += P[:]; C += C[:]; N += [(-a, -b, -c) for a, b, c in N]; T += [[o + k for k in t[::-1]] for t in T]
    P = np.array(P, np.float32); assert len(T) <= 20000, (name, len(T)); assert len(P) < 60000
    np.savez_compressed(f"{OUT}/{name}.npz", p=P, c=np.clip(np.array(C, np.float32), 0, 1), t=np.array(T, np.uint32), n=np.array(N, np.float32))
    print(f"MESH {name}: {len(T)} tris {len(P)} verts size {np.ptp(P, axis=0).round(2)}")
    if colliders is not None:
        import json; json.dump(colliders, open(f"{OUT}/{name}.col.json", "w"))

def srgb(h):
    h = h.lstrip("#"); return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))

def mix(a, b, t):
    t = max(0, min(1, t)); return tuple(x + (y - x) * t for x, y in zip(a, b))
