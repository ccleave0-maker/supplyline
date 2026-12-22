"""Every prop in the game except the trees, modelled in Blender through Python with smooth, bevelled, real-world forms.

  build_assets.py [group ...]      groups: rocks gear rider park lifts buildings vehicles pickups  (none = all), then packs
Writes cache/props.npz (v2, see docs/ARCHITECTURE.md), assets/props.blend and assets/SummitSend_Props.glb.

Blender axes here: +X right, +Y forward (nose of the ski, front of the body), +Z up, one unit = one stud. In Roblox: X right, Y up, -Z forward.
"""
import bpy, bmesh, glob, json, math, os, pickle, sys
import numpy as np
from mathutils import Vector, noise as mnoise
from scipy import sparse
from scipy.interpolate import PchipInterpolator
from scipy.spatial import cKDTree
from geo import D
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets'); CACHE = f'{D}/props_v2'; os.makedirs(CACHE, exist_ok=True); TAU = 2 * math.pi
SNOW, SNOWB = (240, 245, 252), (214, 226, 244); STEEL, DARK, BLACK = (168, 173, 180), (62, 66, 74), (26, 27, 31); TILE = 6.0
unit = lambda v: v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-12)
def rot(ax, a):
    c, n = math.cos(a), math.sin(a); return np.array({'x': [[1, 0, 0], [0, c, -n], [0, n, c]], 'y': [[c, 0, n], [0, 1, 0], [-n, 0, c]], 'z': [[c, -n, 0], [n, c, 0], [0, 0, 1]]}[ax])
def mix(a, b, t): return tuple(int(x + (y - x) * t) for x, y in zip(a, b))
def smoothstep(a, b, x): t = np.clip((np.asarray(x, float) - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)

def _chamfer():
    V, N, ix, F = [], [], {}, []
    for c in np.ndindex(2, 2, 2):
        for ax in range(3): g = np.array(c) * 2. - 1; ix[c, ax] = len(V); V.append(g); N.append(np.eye(3)[ax] * g[ax])
    V, N = np.array(V), np.array(N); P = V * .8 + N * .2
    for ax in range(3):
        u, w = [k for k in range(3) if k != ax]; q = lambda a, i, j: tuple({ax: a, u: i, w: j}[k] for k in range(3))
        for a in (0, 1): F.append([ix[q(a, i, j), ax] for i, j in ((0, 0), (1, 0), (1, 1), (0, 1))]); F += [[ix[q(0, a, b), u], ix[q(1, a, b), u], ix[q(1, a, b), w], ix[q(0, a, b), w]] for b in (0, 1)]
    F += [[ix[c, 0], ix[c, 1], ix[c, 2]] for c in np.ndindex(2, 2, 2)]; return V, N, [f if np.dot(np.cross(P[f[1]] - P[f[0]], P[f[2]] - P[f[0]]), P[f].mean(0)) > 0 else f[::-1] for f in F]
CHAM_V, CHAM_N, CHAM_F = _chamfer()
class B:
    """Triangle collector. Each piece has a Roblox material, optional texture and flags, and its own smoothing angle."""
    ALL = {}
    def __init__(s, name, ao=6.0, seed=1, floor=.5): s.name, s.ao, s.floor = name, ao, floor; s.P, s.T, s.C, s.NN, s.UV, s.K, s.G, s.SH = [], [], [], [], [], [], [], []; s.nv = s.ng = 0; s.r = np.random.default_rng(seed); s.keys = {}; s.warp = None; s.bev = 0; B.ALL[name] = s
    def add(s, V, F, col, mat='SmoothPlastic', M=None, N=None, uv=None, sharp=40, tint=0, refl=0, trans=0, two=0, alpha=0, tex=None):
        """V vertices, F faces (counter-clockwise from outside), col one colour or one per face or (k='v') one per vertex."""
        V = np.asarray(V, float); F = [tuple(f) for f in F] if not isinstance(F, np.ndarray) else F
        if M is not None: R = np.asarray(M[0]); V = V @ R.T + np.asarray(M[1]); N = None if N is None else np.asarray(N) @ R.T
        if s.warp: V = s.warp(V)
        col = np.asarray(col, float); pv = col.ndim == 2 and len(col) == len(V) and len(col) != len(F); T, fi = [], []
        if isinstance(F, np.ndarray) and F.shape[1] == 3: T = F; fi = np.arange(len(F))
        elif isinstance(F, np.ndarray) and F.shape[1] == 4:
            a = np.linalg.norm(V[F[:, 0]] - V[F[:, 2]], axis=1) <= np.linalg.norm(V[F[:, 1]] - V[F[:, 3]], axis=1); T = np.where(a[:, None], F[:, [0, 1, 2]], F[:, [0, 1, 3]]); T2 = np.where(a[:, None], F[:, [0, 2, 3]], F[:, [1, 2, 3]]); T = np.vstack([T, T2]); fi = np.tile(np.arange(len(F)), 2)
        else:
            for i, f in enumerate(F):
                for k in range(1, len(f) - 1): T.append((f[0], f[k], f[k + 1])); fi.append(i)
            T = np.array(T, int).reshape(-1, 3); fi = np.array(fi, int)
        e = np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1); ok = e > 1e-9; T, fi = T[ok], fi[ok]; n = len(T)
        c = col[T] if pv else np.repeat(col[fi][:, None], 3, 1) if col.ndim == 2 else np.tile(col, (n, 3, 1)); key = (mat, tex, alpha, two, tint, round(float(refl), 2), round(float(trans), 2)); k = s.keys.setdefault(key, len(s.keys))
        s.P.append(V); s.T.append(T + s.nv); s.nv += len(V); s.C.append(c); s.NN.append(np.asarray(N)[T] if N is not None else np.full((n, 3, 3), np.nan)); s.UV.append(np.asarray(uv, float)[T] if uv is not None else np.full((n, 3, 2), np.nan))
        s.K.append(np.full(n, k)); s.G.append(np.full(n, s.ng)); s.SH.append(np.full(n, float(sharp))); s.ng += 1; return s
    # ---- shapes
    def rbox(s, c, d, col, mat='SmoothPlastic', r=None, M=None, taper=1.0, n=None, lean=0, **k):
        """Box with rounded edges and corners; taper shrinks the top, lean pushes the top along +Y; n = bevel steps, 0 = one strip shaded round."""
        h = np.asarray(d, float) / 2; r = min(r if r is not None else .18 * h.min() + .02, h.min() * .98); n = s.bev if n is None else n
        if n == 0: V = CHAM_V * (h - r) + CHAM_N * r; t = (V[:, 2] / h[2] + 1) / 2; k_ = 1 + (taper - 1) * t; V = np.c_[V[:, 0] * k_, V[:, 1] * k_ + lean * t, V[:, 2]]; return s.add(V + c, CHAM_F, col, mat, M, CHAM_N, sharp=95, **k)
        a = np.r_[-np.linspace(1, 0, n + 1), np.linspace(0, 1, n + 1)]; a = np.tan(a * math.pi / 4); sg = np.r_[-np.ones(n + 1), np.ones(n + 1)]; m = len(a); V, N, F = [], [], []
        for ax in range(3):
            for w in (-1, 1):
                u, v = [(1, 2), (2, 0), (0, 1)][ax]; I, J = np.meshgrid(np.arange(m), np.arange(m), indexing='ij'); q = np.zeros((m, m, 3)); q[..., ax] = w; q[..., u] = a[I]; q[..., v] = a[J]; q = unit(q); ce = np.zeros((m, m, 3)); ce[..., ax] = w * (h[ax] - r); ce[..., u] = sg[I] * (h[u] - r); ce[..., v] = sg[J] * (h[v] - r)
                o = sum(len(x) for x in V); V.append((ce + q * r).reshape(-1, 3)); N.append(q.reshape(-1, 3)); i, j = [x.ravel() for x in np.meshgrid(np.arange(m - 1), np.arange(m - 1), indexing='ij')]; f = np.c_[i * m + j, (i + 1) * m + j, (i + 1) * m + j + 1, i * m + j + 1] + o; F.append(f if w > 0 else f[:, ::-1])
        V, N = np.vstack(V), np.vstack(N); t = (V[:, 2] / h[2] + 1) / 2; k_ = 1 + (taper - 1) * t; V[:, 0] *= k_; V[:, 1] = V[:, 1] * k_ + lean * t; return s.add(V + c, np.vstack(F), col, mat, M, N if taper > .8 and abs(lean) < .3 * d[2] else None, sharp=50, **k)
    def tube(s, a, b, ra, rb, col, mat='SmoothPlastic', n=12, caps=True, M=None, bevel=.12, **k):
        a, b = np.array(a, float), np.array(b, float); L = np.linalg.norm(b - a); w = (b - a) / (L + 1e-9); u = np.cross(w, [0, 0, 1] if abs(w[2]) < .9 else [1, 0, 0]); u /= np.linalg.norm(u); v = np.cross(w, u); e = min(bevel * min(ra, rb), L * .3) if caps else 0
        prof = [(0, 0), (ra - e, 0), (ra, e), (rb, L - e), (rb - e, L), (0, L)] if caps else [(ra, 0), (rb, L)]; return s.lathe(prof, col, mat, n, M=(np.c_[u, v, w], a) if M is None else (np.asarray(M[0]) @ np.c_[u, v, w], np.asarray(M[0]) @ a + M[1]), **k)
    def lathe(s, prof, col, mat='SmoothPlastic', n=24, c=(0, 0, 0), M=None, sharp=40, **k):
        """Spin (radius, height) points, listed bottom to top on the outside, around Z."""
        t = np.arange(n) / n * TAU; V = np.array([(r * math.cos(a) + c[0], r * math.sin(a) + c[1], z + c[2]) for r, z in prof for a in t]); i, j = [x.ravel() for x in np.meshgrid(np.arange(len(prof) - 1), np.arange(n), indexing='ij')]; j2 = (j + 1) % n
        if hasattr(col[0], '__len__'): col = np.asarray(col, float)[i]
        return s.add(V, np.c_[i * n + j, i * n + j2, (i + 1) * n + j2, (i + 1) * n + j], col, mat, M, sharp=sharp, **k)
    def grid(s, P, col, mat='SmoothPlastic', M=None, wrap=False, flip=False, uv=None, sharp=60, **k):
        """P: (rows, cols, 3). Outside is on the left of rows x cols; col: one colour, per face fn(i, j), or (rows, cols, 3)."""
        a, b = P.shape[:2]; i, j = [x.ravel() for x in np.meshgrid(np.arange(a - 1), np.arange(b if wrap else b - 1), indexing='ij')]; j2 = (j + 1) % b; F = np.c_[i * b + j, i * b + j2, (i + 1) * b + j2, (i + 1) * b + j]; F = F[:, ::-1] if flip else F
        if callable(col): col = np.array([col(x, y) for x, y in zip(i, j)], float)
        elif np.ndim(col) == 3: col = np.asarray(col, float).reshape(-1, 3)
        return s.add(P.reshape(-1, 3), F, col, mat, M, uv=None if uv is None else np.asarray(uv).reshape(-1, 2), sharp=sharp, **k)
    def ball(s, c, r, col, mat='SmoothPlastic', sub=3, sq=(1, 1, 1), M=None, rough=0, freq=2.0, **k):
        V, F = ico(sub); d = np.ones(len(V))
        if rough: d += rough * fbm(V * freq + s.r.uniform(0, 50, 3), 4)
        return s.add(V * d[:, None] * r * np.array(sq) + c, F, col, mat, M, sharp=80, **k)
    def pipe(s, pts, r, col, mat='SmoothPlastic', n=8, smooth=0, closed=False, M=None, caps=True, **k):
        """Round tube along a polyline (Catmull-Rom smoothed when smooth > 0). r may be one radius per point."""
        P = np.asarray(pts, float); R = np.ones(len(P)) * r
        if smooth:
            t = np.arange(len(P) + (1 if closed else 0)); Q = np.vstack([P, P[:1]]) if closed else P; from scipy.interpolate import CubicSpline
            cs = CubicSpline(t, Q, bc_type='periodic' if closed else 'natural'); q = np.linspace(0, t[-1], (len(t) - 1) * smooth + 1); P = cs(q); R = np.interp(q, t, np.r_[R, R[:1]] if closed else R); P, R = (P[:-1], R[:-1]) if closed else (P, R)
        T = unit(np.roll(P, -1, 0) - np.roll(P, 1, 0)) if closed else unit(np.gradient(P, axis=0)); u = np.cross(T[0], [0, 0, 1.]); u = np.cross(T[0], [1., 0, 0]) if np.linalg.norm(u) < .05 else u; U = []
        for w in T: u = u - w * (u @ w); u /= np.linalg.norm(u) + 1e-9; U.append(u)
        U = np.array(U); V = np.cross(T, U); a = np.arange(n) / n * TAU; G = P[:, None] + R[:, None, None] * (U[:, None] * np.cos(a)[None, :, None] + V[:, None] * np.sin(a)[None, :, None])
        if closed: G = np.concatenate([G, G[:1]])
        elif caps: G = np.concatenate([np.repeat(P[:1, None], n, 1), G, np.repeat(P[-1:, None], n, 1)])
        return s.grid(G, col, mat, M, wrap=True, sharp=50, **k)

def ico(sub, _c={}):
    if sub not in _c:
        bm = bmesh.new(); bmesh.ops.create_icosphere(bm, subdivisions=sub, radius=1); _c[sub] = np.array([v.co[:] for v in bm.verts]), np.array([[v.index for v in f.verts] for f in bm.faces]); bm.free()
    return _c[sub]
def fbm(P, oct=5, gain=.5, ridged=False):
    f = (lambda v: 1 - 2 * abs(v)) if ridged else (lambda v: v); out = np.zeros(len(P)); a, q = 1.0, 1.0
    for _ in range(oct): out += a * np.array([f(mnoise.noise((x * q, y * q, z * q))) for x, y, z in P]); a *= gain; q *= 2.03
    return out
def vnormals(V, F):
    n = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]); N = np.zeros_like(V)
    for k in range(3): np.add.at(N, F[:, k], n)
    return unit(N)
def decimate(V, F, faces):
    me = bpy.data.meshes.new('d'); me.from_pydata(V.tolist(), [], F.tolist()); ob = bpy.data.objects.new('d', me); bpy.context.scene.collection.objects.link(ob); bpy.context.view_layer.objects.active = ob; ob.select_set(True)
    m = ob.modifiers.new('D', 'DECIMATE'); m.ratio = faces / len(F); m.use_collapse_triangulate = True; bpy.ops.object.modifier_apply(modifier='D'); me = ob.data; v = np.array([x.co[:] for x in me.vertices]); f = np.array([p.vertices[:] for p in me.polygons]); bpy.data.objects.remove(ob); N = vnormals(V, F); _, i = cKDTree(V).query(v, k=3); return v, f, unit(N[i].mean(1))
def loft(sec, rows, n, phase=0.0):
    """Smooth body through sections (z, half width, half depth, centre x, centre y, squareness)."""
    S_ = np.array([(list(q) + [0, 0, 2.2][len(q) - 3:])[:6] for q in sec], float); z = S_[:, 0]; up = z[-1] > z[0]; o = np.argsort(z); q = np.linspace(z[0], z[-1], rows); f = PchipInterpolator(z[o], S_[o, 1:])(q); a = np.arange(n) / n * TAU + phase
    e = 2 / f[:, 4:5]; ca, sa = np.cos(a)[None], np.sin(a)[None]; X = f[:, 0:1] * np.sign(ca) * np.abs(ca) ** e + f[:, 2:3]; Y = f[:, 1:2] * np.sign(sa) * np.abs(sa) ** e + f[:, 3:4]; return np.stack([X, Y, np.repeat(q[:, None], n, 1)], -1), a, q
def ring_normals(P):
    dz = np.gradient(P, axis=0); da = np.roll(P, -1, 1) - np.roll(P, 1, 1); n = unit(np.cross(da, dz)); return n if P[-1, 0, 2] > P[0, 0, 2] else -n
def dome(P, k, first, last):
    """Close the ends of a loft with rounded caps of height first / last (studs, 0 = leave open)."""
    out = [P]; up = np.sign(P[-1, 0, 2] - P[0, 0, 2])
    for end, h in ((0, first), (-1, last)):
        if not h: continue
        c = P[end].mean(0); rings = []
        for t in np.linspace(0, math.pi / 2, k + 1)[1:]: q = c + (P[end] - c) * max(math.cos(t), 1e-4); q[:, 2] = c[2] + (P[end][:, 2] - c[2]) * math.cos(t) + h * math.sin(t) * up * (1 if end else -1); rings.append(q)
        out = [np.array(rings[::-1])] + out if end == 0 else out + [np.array(rings)]
    return np.concatenate(out)
def cloth(rows, n, ky, kx, seed, sharp=1.0, warp=.35):
    """Fabric folds on a sleeve: long around the limb, short along it. Periodic around. Roughly -1..1."""
    r = np.random.default_rng(seed); f0 = np.fft.fftfreq(rows)[:, None] * rows; f1 = np.fft.rfftfreq(n)[None] * n; a = np.exp(-((np.abs(f0) - ky) / (ky * .45)) ** 2) * np.exp(-(f1 / kx) ** 2); a[0] = 0
    def one(): z = np.fft.irfft2(a * np.exp(2j * np.pi * r.random(a.shape)) * r.rayleigh(size=a.shape), s=(rows, n)); return z / (z.std() + 1e-9)
    z = one(); return np.tanh((1 - np.abs(z) * sharp) * .9 + .15 * one())

GROUPS = {}
def group(f): GROUPS[f.__name__] = f; return f

# ================================================================ rocks
def rock(name, seed, sq, size=5.0, base=(112, 109, 108)):
    """Sculpted at 10k triangles: cleaved planes, ledges and grain; then reduced, keeping the sculpt's own normals."""
    s = B(name, ao=4, seed=seed); r = s.r; V, F = ico(5); p = V.copy(); pl = [(unit(v), r.uniform(.5, .92)) for v in r.normal(size=(18, 3)) * [1, 1, .8]]
    tilt = unit(np.array([.25 * r.normal(), .25 * r.normal(), 1])); h = p @ tilt; led = .04 * np.tanh(3 * np.sin(h * 13 + 1.8 * fbm(p * 1.3 + seed, 2))); p = p * (1 + led + .085 * fbm(p * 1.9 + 3 * seed, 5, .58, True) - .06)[:, None]
    for n, d in pl: k = p @ n - d; p = p - n[None] * np.maximum(k, 0)[:, None] * .9
    p = p * np.array(sq) * size
    N = vnormals(p, F); cr = fbm(p * .5 + 9, 3); v, f, nn = decimate(p, F, 760); tone = 1 + .16 * np.sin(v @ tilt * 1.6 + 2 * fbm(v * .25, 2)) + .10 * fbm(v * .9 + 4, 3); col = np.clip(np.array(base)[None] * tone[:, None] * (1 + np.array([.03, 0, -.03])[None] * fbm(v * .3 + 7, 2)[:, None]), 0, 235)
    s.add(v, f, col, 'Slate' if seed != 6 else 'Rock', N=nn)
    # snow lying on every shelf: a second skin lifted where the rock faces up, dipping under the rock at its edge
    w = N[:, 2] + .16 * cr; m = smoothstep(.58, .9, w); A = sparse.coo_matrix((np.ones(len(F) * 6), (np.r_[F[:, 0], F[:, 1], F[:, 2], F[:, 1], F[:, 2], F[:, 0]], np.r_[F[:, 1], F[:, 2], F[:, 0], F[:, 0], F[:, 1], F[:, 2]])), shape=(len(p),) * 2).tocsr(); A = sparse.diags(1 / np.asarray(A.sum(1)).ravel()) @ A; q = p.copy()
    for _ in range(10): m = .4 * m + .6 * (A @ m); q = .55 * q + .45 * (A @ q)
    q = q + (N * .55 + [0, 0, .75]) * ((m - .34) * size * .13)[:, None]; keep = m[F].max(1) > .1; g = F[keep]; u, inv = np.unique(g, return_inverse=True); v, f, nn = decimate(q[u], inv.reshape(-1, 3), 420); s.add(v, f, SNOW, 'Snow', N=nn)
@group
def rocks(): rock('Rock_A', 2, (1, .8, .7)); rock('Rock_B', 6, (.8, 1, 1.1), base=(104, 101, 104)); rock('Rock_C', 9, (1.5, 1, .55), base=(120, 113, 106))

# ================================================================ the rider: eight overlapping clothed segments, helmets, goggles
CLOTH = (228, 228, 230); GREY = (150, 152, 158)          # tinted pieces are near white; accent pieces (tint 2) carry a neutral grey if left untinted
def grid_normals(P, flip):
    F = []; a, b = P.shape[:2]; i, j = [x.ravel() for x in np.meshgrid(np.arange(a - 1), np.arange(b), indexing='ij')]; j2 = (j + 1) % b; F = np.r_[np.c_[i * b + j, i * b + j2, (i + 1) * b + j2], np.c_[i * b + j, (i + 1) * b + j2, (i + 1) * b + j]]; n = vnormals(P.reshape(-1, 3), F).reshape(P.shape); return -n if flip else n
class Limb:
    """One clothed segment: smooth body, then folds, baffles and seams pushed along its normals, then rounded ends."""
    def __init__(s, sec, rows, n): s.P, s.a, s.z = loft(sec, rows, n); s.N = ring_normals(s.P); s.rows, s.n, s.down = rows, n, s.z[-1] < s.z[0]
    def push(s, d): s.P = s.P + s.N * np.broadcast_to(d, s.P.shape[:2])[..., None]; return s
    def folds(s, amp, ky, kx, seed, where=None): m = np.ones(s.rows) if where is None else where(np.abs(s.z)); return s.push(amp * cloth(s.rows, s.n, ky, kx, seed) * m[:, None])
    def baffles(s, z0, z1, pitch, amp, seed, flat=None):
        """Quilted down tubes: round between the stitch lines, puckered along them."""
        k = smoothstep(min(z0, z1) - .02, min(z0, z1) + .05, s.z) * smoothstep(max(z0, z1) + .02, max(z0, z1) - .05, s.z); b = np.abs(np.sin(np.pi * (s.z - z0) / pitch)) ** .55; pk = cloth(s.rows, s.n, s.rows / 14, 11, seed); d = (amp * (b - .35) * k)[:, None] + .30 * amp * pk * ((1.15 - b) * k)[:, None] + .30 * amp * cloth(s.rows, s.n, 3, 4, seed + 1) * (b * k)[:, None]
        return s.push(d if flat is None else d * (1 - np.exp(-(np.angle(np.exp(1j * (s.a - flat))) / .115) ** 4))[None])
    def at(s, z, a):
        i = np.interp(z, *((s.z, np.arange(s.rows)) if not s.down else (s.z[::-1], np.arange(s.rows)[::-1]))); j = (a / TAU * s.n) % s.n; i0, j0 = min(int(i), s.rows - 2), int(j); u, v = i - i0, j - j0; g = lambda A: (A[i0, j0] * (1 - v) + A[i0, (j0 + 1) % s.n] * v) * (1 - u) + (A[i0 + 1, j0] * (1 - v) + A[i0 + 1, (j0 + 1) % s.n] * v) * u; return g(s.P), g(s.N)
    def put(s, b, bands, first=0, last=0, k=4, mat='Fabric', cs=2):
        """bands: [(z where it starts, colour, tint)] from the first row on. cs: keep every cs-th column; normals stay those of the dense cloth."""
        P = dome(s.P, k, first, last); N = grid_normals(P, s.down); zz = np.r_[np.full(k if first else 0, s.z[0]), s.z, np.full(k if last else 0, s.z[-1])]; cut = [0] + [int(np.argmin(np.abs(zz - z))) + 0 for z, _, _ in bands[1:]] + [len(P) - 1]
        for (z, c, t), i0, i1 in zip(bands, cut, cut[1:]):
            Q, M = P[i0:i1 + 1, ::cs], N[i0:i1 + 1, ::cs]; w = Q.shape[1]; h = len(Q); i, j = [x.ravel() for x in np.meshgrid(np.arange(h - 1), np.arange(w), indexing='ij')]; j2 = (j + 1) % w; F = np.c_[i * w + j, i * w + j2, (i + 1) * w + j2, (i + 1) * w + j]; b.add(Q.reshape(-1, 3), F[:, ::-1] if s.down else F, c, mat, N=M.reshape(-1, 3), tint=t)
        return s
    def line(s, b, za, r=.014, col=BLACK, mat='Rubber', off=.004, n=6, **k):
        """Zip or seam laid on the surface through (z, angle) points."""
        q = np.array(za, float); t = np.linspace(0, 1, 16 if abs(q[-1, 0] - q[0, 0]) < 1.5 else 30); u = np.linspace(0, 1, len(q)); pts = [(lambda p, m: p + m * off)(*s.at(np.interp(x, u, q[:, 0]), np.interp(x, u, q[:, 1]))) for x in t]; b.pipe(pts, r, col, mat, n=n, **k)
    def patch(s, b, z, a, hz, ha, h, col, tint=0, mat='Fabric', m=9):
        """Padded pocket or patch that follows the surface."""
        G = np.zeros((m, m, 3)); u = np.sin(np.linspace(-1, 1, m) * math.pi / 2)
        for i, x in enumerate(u):
            for j, y in enumerate(u): p, n = s.at(z + x * hz, a + y * ha); G[i, j] = p + n * (h * (1 - max(abs(x), abs(y)) ** 6) - .012)
        b.grid(G, col, mat, tint=tint, sharp=80)

def cuffed(P, w, turn=.05, deep=.16):
    """Fold an open end back inside so an opening looks thick."""
    c = P[-1].mean(0); s = np.sign(P[-1, 0, 2] - P[0, 0, 2]); r = lambda k, dz: np.where([[True, True, False]], c + (P[-1] - c) * k, P[-1] + [0, 0, dz * s]); return np.concatenate([P, [r(1 - w * .4, turn * .7), r(1 - w, turn * .2), r(1 - w * 1.25, -deep)]])
@group
def rider():
    # ---- jacket
    s = B('Rider_Torso', ao=.7, seed=1, floor=.42); t = Limb([(-.46, .67, .49, 0, -.01, 2.5), (-.34, .69, .505, 0, 0, 2.5), (-.05, .635, .47, 0, 0, 2.45), (.45, .65, .475, 0, .02, 2.4), (.95, .715, .485, 0, .02, 2.4), (1.25, .735, .455, 0, .0, 2.35), (1.45, .675, .40, 0, -.01, 2.3), (1.60, .49, .345, 0, -.015, 2.2), (1.73, .345, .315, 0, 0, 2.1), (1.86, .33, .315, 0, .015, 2.1), (1.95, .335, .325, 0, .025, 2.1)], 50, 52)
    t.baffles(-.44, 1.1525, .2275, .052, 3, math.pi / 2).folds(.013, 16, 2.4, 5, lambda z: smoothstep(1.18, 1.3, z) * smoothstep(1.72, 1.5, z)); seam = sum(np.exp(-((np.angle(np.exp(1j * (t.a - q)))) / .05) ** 2) for q in (0, math.pi)); t.push(-.022 * seam[None] * smoothstep(1.3, 1.1, t.z)[:, None]); t.push(-.014 * np.exp(-((t.z - 1.19) / .022) ** 2)[:, None])
    t.P = cuffed(t.P, .16, .03, .2); t.z = np.r_[t.z, 1.951, 1.952, 1.953]; t.rows += 3; t.N = grid_normals(t.P, False); t.put(s, [(-.6, CLOTH, 1), (1.19, GREY, 2)]); f = math.pi / 2
    t.line(s, [(-.45, f), (1.93, f)], .02, (30, 31, 35), off=.020); [t.line(s, [(-.43, f + q), (1.9, f + q)], .008, (90, 92, 98), 'Fabric', off=.016, n=5) for q in (-.075, .075)]; p, n = t.at(1.84, f); s.rbox(p + n * .03, (.035, .03, .11), STEEL, 'Metal')
    t.line(s, [(1.05, f - .30), (.80, f - .36)], .013, (34, 35, 40)); p, n = t.at(.80, f - .36); s.rbox(p + n * .022, (.028, .024, .08), STEEL, 'Metal')
    for sd in (-1, 1): t.line(s, [(.30, f + sd * .62), (-.14, f + sd * .92)], .016, (34, 35, 40)); p, n = t.at(-.14, f + sd * .92); s.rbox(p + n * .024, (.03, .026, .085), STEEL, 'Metal')
    s.grid(np.array([[(q * .67 * math.cos(x), q * .495 * math.sin(x) - .01, z) for x in np.arange(40) / 40 * TAU] for q, z in ((.93, -.32), (.985, -.45), (1.015, -.485), (1.02, -.46))]), (44, 46, 52), 'Fabric', wrap=True, sharp=80)      # elastic hem
    h = [(-.33, .13, 1.80, .06), (-.42, -.06, 1.76, .10), (-.36, -.27, 1.70, .145), (-.17, -.40, 1.655, .17), (0, -.435, 1.64, .175), (.17, -.40, 1.655, .17), (.36, -.27, 1.70, .145), (.42, -.06, 1.76, .10), (.33, .13, 1.80, .06)]; i0 = len(s.P); s.pipe([q[:3] for q in h], [q[3] for q in h], GREY, 'Fabric', n=12, smooth=3, tint=2); V = s.P[-1]; V += .026 * (cloth(len(V) // 12, 12, 5, 3, 7).reshape(-1, 1)) * unit(V - [0, -.18, 1.68])      # hood lying on the shoulders
    # ---- legs
    s = B('Rider_Pelvis', ao=.6, floor=.45); t = Limb([(.56, .50, .385, 0, 0, 2.4), (.3, .54, .415, 0, 0, 2.4), (.05, .585, .45, 0, -.02, 2.4), (-.16, .56, .435, 0, -.02, 2.4), (-.32, .40, .35, 0, 0, 2.2)], 16, 36).folds(.014, 4, 3, 11); t.put(s, [(1, CLOTH, 1)], .05, .14); s.lathe([(1.0, .40), (1.03, .41), (1.03, .50), (1.0, .51)], (40, 41, 46), 'Fabric', 36, M=(np.diag([.525, .405, 1]), (0, 0, 0)))
    s = B('Rider_Thigh', ao=.6, floor=.45); t = Limb([(.05, .29, .35, 0, 0, 2.2), (-.3, .32, .365, 0, 0, 2.2), (-.7, .305, .335, 0, .01, 2.15), (-1.05, .285, .31, 0, .015, 2.1), (-1.3, .275, .30, 0, .01, 2.1)], 30, 40).folds(.026, 7, 2.6, 21, lambda z: .35 + .65 * np.maximum(smoothstep(.55, .1, z), smoothstep(.8, 1.2, z))); t.put(s, [(1, CLOTH, 1)], .3, .25, 5); t.N = grid_normals(t.P, True)
    for a in (0, math.pi): t.line(s, [(-.12, a + .1), (-.85, a + .1)], .008, (44, 45, 50), off=.014, n=5)
    s = B('Rider_Shin', ao=.6, floor=.45); t = Limb([(0, .28, .30, 0, .005, 2.1), (-.3, .275, .30, 0, -.015, 2.1), (-.65, .295, .33, 0, -.01, 2.1), (-.95, .33, .375, 0, .02, 2.15), (-1.12, .345, .40, 0, .035, 2.2)], 28, 40).folds(.026, 6.5, 2.8, 31, lambda z: .45 + .55 * np.maximum(smoothstep(.4, .05, z), smoothstep(.6, .95, z))); t.P = cuffed(t.P, .1, .02, .25); t.z = np.r_[t.z, -1.121, -1.122, -1.123]; t.rows += 3; t.N = grid_normals(t.P, True); t.put(s, [(1, CLOTH, 1), (-1.03, (48, 50, 56), 0)], .25, 0, 5)
    t.rows -= 3; t.z = t.z[:-3]; t.patch(s, -.84, 0, .17, .5, .034, (50, 52, 58)); t.patch(s, -.84, math.pi, .17, .5, .034, (50, 52, 58)); t.patch(s, -.06, math.pi / 2, .2, .55, .03, CLOTH, 1)
    # ---- arms
    s = B('Rider_UpperArm', ao=.6, floor=.45); t = Limb([(0, .255, .275, 0, 0, 2.1), (-.3, .245, .265, 0, 0, 2.1), (-.7, .225, .24, 0, 0, 2.1), (-1.0, .215, .23, 0, 0, 2.1)], 30, 36).baffles(-.2, -1.05, .2125, .036, 41).folds(.013, 9, 2.6, 42, lambda z: np.maximum(smoothstep(.25, .1, z), smoothstep(.75, .95, z))); t.put(s, [(1, GREY, 2), (-.19, CLOTH, 1)], .25, .2, 5)
    s = B('Rider_Forearm', ao=.6, floor=.45); t = Limb([(0, .215, .23, 0, 0, 2.1), (-.3, .215, .23, 0, .005, 2.1), (-.62, .195, .205, 0, 0, 2.1), (-.84, .165, .172, 0, 0, 2.1), (-.95, .135, .142, 0, 0, 2.1)], 30, 36).baffles(-.02, -.8, .195, .033, 51).folds(.014, 9, 2.6, 52, lambda z: np.maximum(smoothstep(.3, .05, z), smoothstep(.7, .85, z))); t.put(s, [(1, CLOTH, 1), (-.86, (46, 48, 54), 0)], .2, .03, 5); s.rbox((0, .165, -.83), (.10, .03, .085), (46, 48, 54), 'Rubber')
    # ---- glove: gauntlet and a fist closed round a pole that runs front to back
    s = B('Rider_Hand', ao=.35, floor=.4); G = (44, 45, 50); t = Limb([(.13, .185, .195, 0, 0, 2.2), (.02, .165, .175, 0, 0, 2.2), (-.07, .135, .15, 0, 0, 2.2), (-.16, .165, .19, 0, 0, 2.5), (-.24, .17, .205, 0, 0, 2.6), (-.30, .13, .19, 0, 0, 2.4)], 16, 28).folds(.007, 5, 3, 61); t.put(s, [(1, G, 0)], .02, .04, 3, 'Leather'); s.lathe([(1.02, .095), (1.09, .10), (1.09, .15), (1.0, .155)], GREY, 'Fabric', 24, M=(np.diag([.18, .19, 1]), (0, 0, 0)), tint=2).rbox((0, .172, -.05), (.14, .035, .06), (26, 27, 31), 'Rubber')
    for i, y in enumerate((-.145, -.048, .05, .145)):      # four fingers curl down both sides and under the grip
        k = (.92, 1, 1.02, .97)[i]; q = [(sd * .118 * k * math.sin(x), y, -.285 - .115 * k * (1 - math.cos(x)) + .02) for sd, x in [(1, x) for x in np.linspace(-1.9, 1.9, 10)]]; s.pipe([(p[0], p[1], -.40 + .115 * k * (1 - math.cos(x)) * 1.05) for p, x in zip(q, np.linspace(-1.9, 1.9, 10))], .056 * k, G, 'Leather', n=8); s.rbox((0, y, -.452), (.10, .07, .03), (70, 72, 80), 'Rubber')
    s.pipe([(-.10, .20, -.17), (-.04, .235, -.23), (.05, .235, -.29), (.12, .20, -.33)], [.06, .062, .058, .045], G, 'Leather', n=10, smooth=3)
    # ---- balaclava and neck warmer
    s = B('Rider_Head', ao=.5, floor=.45); K = (40, 42, 47); t = Limb([(-.14, .27, .26, 0, 0, 2.1), (.02, .245, .245, 0, .01, 2.1), (.2, .235, .25, 0, .035, 2.1), (.33, .245, .295, 0, .055, 2.1), (.40, .235, .29, 0, .06, 2.1)], 18, 40).folds(.016, 5.5, 3, 71, lambda z: 1 + 0 * z); t.put(s, [(-1, (52, 54, 60), 0)], 0, .02)
    V, F = ico(4); p = V * [.268, .335, .395]; y, z = V[:, 1], V[:, 2]; p[:, 0] *= 1 - .16 * smoothstep(0, -1, z); p[:, 1] += .05 * smoothstep(.1, -.9, z) * smoothstep(-.2, .6, y); d = lambda cx, cy, cz, w: np.exp(-(((p - [cx, cy, cz]) / w) ** 2).sum(1)); p[:, 1] += .085 * d(0, .33, -.055, (.062, .2, .10)) + .022 * d(0, .3, -.20, (.12, .2, .045)); s.add(p + [0, .03, .62], F, K, 'Fabric', sharp=180)
    helmets(); goggles()

HC, HR = np.array([0, .02, .655]), np.array([.372, .455, .455])      # helmet centre and radii, shared by the goggle straps
def helmets():
    for k in range(1, 6):
        s = B(f'Helmet_{k}', ao=.5, floor=.5); n, m = 48, 14; a = np.arange(n) / n * TAU; fr = np.sin(a); W = (232, 232, 234); R = HR * (1.03 if k == 4 else 1)
        rim = np.interp(np.angle(np.exp(1j * (a - math.pi / 2))) * 0 + np.degrees(np.abs(np.angle(np.exp(1j * (a - math.pi / 2))))), [0, 50, 72, 100, 135, 180], [.835, .835, .74, .44, .37, .35] if k != 4 else [.86, .85, .72, .30, .24, .22]); rim = np.array([np.interp(x, [0, 1], [rim[i], rim[i]]) for i, x in enumerate(a * 0)]); rim = np.convolve(np.r_[rim[-3:], rim, rim[:3]], np.ones(7) / 7, 'valid')
        ph = np.arccos(np.clip((rim - HC[2]) / R[2], -.98, .98)); q = np.linspace(0, 1, m)[::-1]; phi = ph[None] * np.maximum(q, 1e-3)[:, None]; D_ = np.stack([np.sin(phi) * np.cos(a), np.sin(phi) * np.sin(a), np.cos(phi)], -1); x, y = D_[..., 0], D_[..., 1]; bump = np.zeros(phi.shape)
        if k == 1: bump += .010 * np.exp(-(x / .10) ** 2) * smoothstep(.1, .5, D_[..., 2])
        if k == 2: bump += .022 * (np.exp(-((np.abs(x) - .34) / .09) ** 2)) * smoothstep(-.1, .5, D_[..., 2]) + .012 * np.exp(-(x / .07) ** 2)
        if k == 3: bump += .006 * smoothstep(.72, .76, q)[:, None]
        if k == 4: bump += .02 * smoothstep(-.55, -.9, y) * np.exp(-(x / .3) ** 2)
        if k == 5: bump += .026 * smoothstep(.16, .24, np.abs(x)) * smoothstep(.62, .5, np.abs(x)) * smoothstep(-.2, .35, D_[..., 2]) - .008 * np.exp(-(x / .12) ** 2)
        P = HC + D_ * R * (1 + bump)[..., None]; c = P[0].mean(0); inn = lambda f_, dz: np.stack([c[0] + (P[0, :, 0] - c[0]) * f_, c[1] + (P[0, :, 1] - c[1]) * f_, P[0, :, 2] + dz], -1); P = np.concatenate([[inn(.86, .10), inn(.90, .01), inn(.955, -.014), inn(.99, -.008)], P]); band = np.abs(x).mean(0) * 0
        shell = lambda sel, col, **kw: None; N = grid_normals(P, False); nr = 4; s.grid(P[:3], (34, 35, 40), 'Rubber', wrap=True, sharp=180)
        if k == 5: C = np.where((np.abs(np.concatenate([np.zeros((4, n)) + 1, x])) < .19)[..., None], np.array([46, 48, 54.]), np.array(W, float)); s.grid(P[2:], C, 'SmoothPlastic', wrap=True, sharp=180, tint=1, refl=.22)
        else: s.grid(P[2:], W, 'SmoothPlastic', wrap=True, sharp=180, tint=1, refl=(.08, .05, .02, .2, 0)[k - 1])
        on = lambda th, ph_, lift: (lambda d: HC + d * R * (1 + lift))(np.array([math.sin(ph_) * math.cos(th), math.sin(ph_) * math.sin(th), math.cos(ph_)]))
        def slot(th, p0, p1, w, col=(24, 25, 28), lift=.004): Q = [on(th, x_, lift) for x_ in np.linspace(p0, p1, 7)]; s.pipe(Q, np.array([.35, .85, 1, 1, 1, .85, .35]) * w, col, 'Rubber', n=8)
        for sd in (-1, 1):
            for th, p0, p1, w in {1: [(62, .42, .72, .022), (62, -.3, -.6, .022), (20, .5, .72, .018)], 2: [(70, .3, .62, .02), (52, .52, .86, .022), (35, .62, .9, .018), (-60, .35, .8, .022), (-35, .55, .85, .018)], 3: [(65, .5, .62, .016)], 4: [(75, .55, .75, .016)], 5: [(66, .34, .72, .024), (40, .6, .92, .02), (-62, .3, .75, .024), (-30, .6, .9, .018)]}[k]:
                p0, p1 = abs(p0), abs(p1); th = math.radians(th); slot(th if sd > 0 else math.pi - th, p0, p1, w)
            if k != 4: s.rbox((sd * .335, -.01, .40), (.085, .34, .40), (38, 40, 45), 'Fabric', r=.04, n=2, taper=1.1); s.pipe([(sd * .345, .08, .25), (sd * .30, .13, .13), (sd * .17, .20, .06), (0, .225, .045)], .016, (28, 29, 33), 'Fabric', smooth=4, n=6)
            s.rbox((sd * .384, .0, .43), (.02, .15, .15), (58, 60, 68), 'Rubber', r=.008) if k in (2, 3, 5) else None
        if k in (2, 3): u = np.linspace(-1, 1, 15); L = .10 if k == 2 else .13; G = np.array([[HC + [R[0] * .80 * x_, R[1] * math.sqrt(1 - .62 * x_ * x_) * .985 + e * L * (1 - .55 * x_ * x_), .205 - .05 * x_ * x_ - e * .035 + z_] for x_ in u] for e, z_ in ((0, .018), (.5, .016), (.95, .008), (1.02, -.004), (.95, -.016), (.5, -.016), (0, -.02))]); s.grid(G, (40, 42, 47), 'Rubber', flip=True, sharp=70)
        if k == 4:      # chin guard
            Q = [(sd * r_ * math.cos(t_) , r_ * 0 + .06 + .46 * math.sin(t_), .33 - .06 * math.sin(t_)) for sd, r_, t_ in [(1, .375, t_) for t_ in np.linspace(0, math.pi, 11)]]; s.pipe(Q, [.075] * 11, W, 'SmoothPlastic', n=14, smooth=3, tint=1, refl=.2, M=(np.diag([1, 1, 1.0]), (0, 0, 0)))
            [s.rbox((x_, .515 - abs(x_) * .25, .27), (.05, .02, .06), (24, 25, 28), 'Rubber', M=None) for x_ in (-.12, 0, .12)]; [s.rbox((sd * .355, 0, .37), (.075, .30, .34), (38, 40, 45), 'Fabric', r=.036, n=2) for sd in (-1, 1)]
def goggles():
    for k in range(1, 5):
        s = B(f'Goggles_{k}', ao=.35, floor=.55); W, H, R, bul = {1: (.285, .145, .42, .02), 2: (.30, .175, .44, .085), 3: (.305, .165, .47, .045), 4: (.275, .125, .40, .01)}[k]; n = 52; a = np.arange(n) / n * TAU; e = 2 / 3.2; X = W * np.sign(np.cos(a)) * np.abs(np.cos(a)) ** e; Z = H * np.sign(np.sin(a)) * np.abs(np.sin(a)) ** e
        Z = Z + np.where(Z < 0, (.062 if k != 3 else .05) * np.exp(-(X / .07) ** 2), 0) - np.where(Z > 0, .018 * (X / W) ** 2, 0); C0 = np.array([0, .492, .645])
        def pt(x, z, d): x = np.asarray(x, float); z = np.asarray(z, float); th = np.arcsin(np.clip(x / R, -1, 1)); return np.stack([x, C0[1] - R * (1 - np.cos(th)) - bul * ((z / H) ** 2) * .8 + d, C0[2] + z], -1)
        q = np.array([1e-3, .3, .55, .75, .9, 1.0]); G = np.array([pt(X * f_, Z * f_, .006 * (1 - f_ ** 4)) for f_ in q]); s.grid(G[::-1], (235, 235, 238), 'SmoothPlastic', wrap=True, sharp=180, tint=1, refl=.45, flip=False)
        fr = (30, 31, 35); O = pt(X, Z, 0); s.pipe(O, .020 if k in (3,) else .030, fr, 'Rubber', n=7, closed=True); I = O.copy(); I[:, 0] *= .97; I[:, 1] -= .10 + .05 * (X / W) ** 2; I[:, 2] = C0[2] + (I[:, 2] - C0[2]) * .97; s.grid(np.array([O, (O + I) / 2 + [0, 0, 0], I]), (38, 39, 44), 'Rubber', wrap=True, sharp=80, flip=True)
        t = np.linspace(-.62, 1, 41); th = np.linspace(math.radians(38), math.radians(-218), 41); rows = []      # strap round the helmet
        for v, lift in ((-.058, .012), (-.05, .030), (0, .036), (.05, .030), (.058, .012)):
            zc = .635 - .03 * np.sin(np.linspace(0, math.pi, 41)); z = (zc + v - HC[2]) / HR[2]; rr = np.sqrt(1 - z ** 2); rows.append(np.stack([HC[0] + HR[0] * (rr + lift) * np.cos(th), HC[1] + HR[1] * (rr + lift) * np.sin(th), zc + v], -1))
        s.grid(np.array(rows), lambda i, j: (52, 54, 61) if i in (0, 3) else (70, 72, 80), 'Fabric', sharp=80, flip=True); [s.rbox((sd * .30, .285, .64), (.05, .10, .115), fr, 'Rubber', r=.018) for sd in (-1, 1)]
        if k == 3: [s.rbox((sd * .322, .27, .64), (.02, .06, .05), STEEL, 'Metal') for sd in (-1, 1)]

# ================================================================ skis, boards, boots, bindings and their printed topsheets
def plan(t, waist, nose, tail):
    """Half width along the length (1 = widest), t = 0 tail .. 1 nose: sidecut and rounded ends."""
    side = waist + (1 - waist) * (2 * t - 1) ** 2; a = np.clip(t / tail, 0, 1); b = np.clip((1 - t) / nose, 0, 1); return side * np.sqrt(np.maximum(1 - (1 - a) ** 2.4, 0)) * np.sqrt(np.maximum(1 - (1 - b) ** 2.4, 0))
RECTS = {**{f'Board_{i + 1}': (i * 146, 0, 146, 544) for i in range(7)}, **{f'Ski_{i + 1}': (i * 146, 544, 146, 480) for i in range(7)}}; TW = 1024
def plank(s, L, w, waist, nose, tail, up, twin, th, base, side, name, glow=None, ny=44, nx=6):
    q = np.linspace(0, 1, ny); t = .5 - .5 * np.cos(np.pi * (q * .86 + .07)); t = (t - t[0]) / (t[-1] - t[0]) * .9992 + .0004; t = .55 * t + .45 * q * .9992 + .0004; hw = plan(t, waist, nose, tail) * w / 2; y = (t - .5) * L
    z = up * np.clip((t - (1 - nose * 1.55)) / (nose * 1.55), 0, 1) ** 2.1 + up * twin * np.clip((tail * 1.55 - t) / (tail * 1.55), 0, 1) ** 2.1 + .035 * np.sin(np.pi * np.clip((t - .12) / .76, 0, 1)); h = th * (.42 + .58 * smoothstep(0, .34, t) * smoothstep(1, .66, t)); r = RECTS[name]
    u = np.linspace(-1, 1, nx + 1); X = hw[:, None] * u * .955; top = np.stack([X, np.repeat(y[:, None], nx + 1, 1), (z + h)[:, None] + .010 * (1 - u ** 2)], -1); uv = np.stack([(r[0] + 1 + (X / (w * .5) * .5 + .5) * (r[2] - 2)) / TW, np.repeat(((r[1] + 1 + (1 - t) * (r[3] - 2)) / TW)[:, None], nx + 1, 1)], -1)
    s.grid(top, (255, 255, 255), 'SmoothPlastic', uv=uv, tex='topsheets', refl=.08, sharp=60, flip=True)
    e = np.stack([np.stack([k * hw, y, z + zz], -1) for k, zz in ((.955, h), (1.0, h * .62), (1.0, .022), (1.0, 0), (.965, 0))], 1)
    for m in (0, 1):
        E = e * [(-1) ** m, 1, 1]; s.grid(E[:, 0:3], side, 'SmoothPlastic', flip=not m, sharp=50); s.grid(E[:, 2:5], (188, 193, 200), 'Metal', flip=not m, sharp=50)
        if glow: k = slice(ny // 7, -ny // 7); s.grid(np.stack([np.c_[E[k, 1, 0] * 1.006, y[k], z[k] + h[k] * .58], np.c_[E[k, 1, 0] * 1.006, y[k], z[k] + h[k] * .36]], 1), glow, 'Neon', flip=not m)
    s.grid(np.stack([hw[:, None] * np.linspace(-.965, .965, 3), np.repeat(y[:, None], 3, 1), np.repeat(z[:, None], 3, 1)], -1), base, 'SmoothPlastic', refl=.05); return lambda yy: float(np.interp(yy, y, z + h))

def shell(sec, rows, n):
    """Loft along the foot: sections (y, half width, bottom, top, squareness)."""
    P, a, q = loft([(y, w, (t_ - b) / 2, 0, (t_ + b) / 2, sq) for y, w, b, t_, sq in sec], rows, n); return np.stack([P[..., 0], P[..., 2], P[..., 1]], -1)
def band(s, prof, a0, a1, w, col, mat, c, tilt=0, n=14, th=.02, M=None):
    """Strap over a rounded form: prof(angle) -> (x, z) around the foot; w along y."""
    a = np.linspace(a0, a1, n); p = np.array([prof(x) for x in a]); d = np.gradient(p, axis=0); nr = unit(np.c_[d[:, 1], -d[:, 0]]); nr *= np.sign((nr * (p - p.mean(0))).sum()); G = []
    for y, lift in ((-w / 2, -.01), (-w / 2, th), (w / 2, th), (w / 2, -.01)): G.append(np.c_[p[:, 0] + nr[:, 0] * lift, np.full(n, y) + tilt * p[:, 1], p[:, 1] + nr[:, 1] * lift] + c)
    s.grid(np.array(G), col, mat, M, sharp=40); s.grid(np.array(G), col, mat, M, sharp=40, flip=True) if False else None
def lean(z0, M=None, low=.44, fwd=.07):
    """Shorten a boot shaft and tip it forward so it stays inside the trouser leg."""
    def f(V):
        Q = V if M is None else (V - M[1]) @ np.asarray(M[0]); h = np.maximum(Q[:, 2] - z0, 0); Q = Q + np.stack([0 * h, h * fwd, h * (low - 1)], -1); return Q if M is None else Q @ np.asarray(M[0]).T + M[1]
    return f
def ski_boot(s, z0, col, trim, acc):
    s.warp = lean(z0 + .28)
    P = shell([(-.40, .135, z0, z0 + .42, 2.6), (-.30, .185, z0 - .0, z0 + .52, 2.8), (-.1, .20, z0, z0 + .52, 2.8), (.12, .205, z0, z0 + .44, 2.9), (.36, .225, z0, z0 + .345, 3.0), (.58, .215, z0, z0 + .285, 2.9), (.72, .15, z0 + .02, z0 + .22, 2.6)], 18, 20); P = np.concatenate([P[:1].mean(1, keepdims=True).repeat(20, 1), P, P[-1:].mean(1, keepdims=True).repeat(20, 1)])
    s.grid(P, col, 'SmoothPlastic', wrap=True, flip=True, sharp=70, refl=.06); s.rbox((0, .60, z0 - .035), (.30, .34, .09), BLACK, 'Rubber', r=.03).rbox((0, -.30, z0 - .035), (.30, .28, .09), BLACK, 'Rubber', r=.03).rbox((0, .15, z0 - .01), (.26, .9, .06), trim, 'Rubber', r=.02)
    C, a, q = loft([(z0 + .26, .222, .275, 0, -.075, 2.5), (z0 + .5, .215, .265, 0, -.045, 2.4), (z0 + .72, .225, .272, 0, -.005, 2.3), (z0 + .93, .238, .285, 0, .035, 2.3), (z0 + 1.0, .24, .288, 0, .05, 2.3)], 9, 24); C[-1, :, 2] += .05 * np.sin(a) * -1; C = cuffed(C, .12, .012, .12); s.grid(C, trim, 'SmoothPlastic', wrap=True, sharp=70, refl=.06)
    L, a, q = loft([(z0 + .85, .205, .25, 0, .03, 2.2), (z0 + 1.08, .212, .258, 0, .055, 2.2), (z0 + 1.15, .20, .245, 0, .065, 2.2)], 5, 24); s.grid(cuffed(L, .22, .01, .2), (32, 33, 38), 'Fabric', wrap=True, sharp=80)
    s.pipe([(0, -.35, z0 + .30), (0, -.325, z0 + .55), (0, -.28, z0 + .85)], [.05, .05, .035], acc, 'SmoothPlastic', n=10, smooth=3); [s.tube((sd * .195, -.07, z0 + .36), (sd * .245, -.07, z0 + .36), .05, .045, STEEL, 'Metal', 14) for sd in (-1, 1)]
    for y, z, w, sl in ((.47, z0 + .30, .205, -.18), (.24, z0 + .385, .21, -.28), (.205, z0 + .63, .205, .1), (.24, z0 + .84, .215, .12)):      # ratchet, lever and wire of each buckle
        hi = z > z0 + .5; q = [(-w * .86, y - (.12 if hi else .02), z - (.02 if hi else .10)), (-w * .45, y + (.03 if hi else 0), z), (0, y + (.075 if hi else .01), z + .012), (w * .5, y + (.03 if hi else 0), z), (w * .9, y - (.12 if hi else .02), z - (.03 if hi else .11))]
        s.pipe(q, .021, (60, 62, 70), 'Metal', n=5, smooth=3); s.rbox((w * .52, y + (.055 if hi else .015), z + .012), (.17, .035, .062) if hi else (.17, .075, .03), STEEL, 'Metal', r=.012, M=None); s.rbox((-w * .42, y + (.06 if hi else .012), z + .01), (.12, .03, .055) if hi else (.12, .065, .028), acc, 'SmoothPlastic', r=.01)
    s.grid(np.array([[(.243 * math.cos(x) * f, .291 * math.sin(x) * f + .045, z0 + z) for x in np.arange(28) / 28 * TAU] for z, f in ((.895, .99), (.90, 1.055), (.985, 1.055), (.99, .99))]), (36, 38, 44), 'Fabric', wrap=True, sharp=60); s.warp = None
def ski_binding(s, z, col, acc):
    s.rbox((0, .12, z + .025), (.24, 1.75, .05), (52, 54, 60), 'SmoothPlastic', r=.018); zt = z + .05
    s.rbox((0, .93, zt + .10), (.25, .34, .20), col, 'SmoothPlastic', r=.06, taper=.82, refl=.05).rbox((0, 1.04, zt + .13), (.12, .24, .10), acc, 'SmoothPlastic', r=.03); [s.rbox((sd * .125, .765, zt + .10), (.07, .13, .13), STEEL, 'Metal', r=.02, M=None).tube((sd * .15, .705, zt + .04), (sd * .15, .705, zt + .15), .034, .034, BLACK, 'Rubber', 12) for sd in (-1, 1)]; s.rbox((0, .60, zt + .012), (.22, .16, .03), BLACK, 'Rubber', r=.01); s.tube((0, 1.02, zt + .17), (0, 1.16, zt + .17), .035, .03, STEEL, 'Metal', 12)
    s.rbox((0, -.60, zt + .03), (.25, .72, .06), STEEL, 'Metal', r=.02).rbox((0, -.58, zt + .19), (.23, .30, .30), col, 'SmoothPlastic', r=.06, taper=.82, lean=.06, refl=.05).rbox((0, -.44, zt + .17), (.19, .10, .11), STEEL, 'Metal', r=.025).rbox((0, -.79, zt + .30), (.13, .32, .05), acc, 'SmoothPlastic', r=.02, M=None).tube((0, -.58, zt + .30), (0, -.58, zt + .355), .05, .045, STEEL, 'Metal', 14)
    for sd in (-1, 1): s.pipe([(sd * .13, -.30, zt + .03), (sd * .275, -.36, zt + .02), (sd * .285, -.70, zt + .05), (sd * .285, -.98, zt + .11)], .013, STEEL, 'Metal', n=5, smooth=2); s.rbox((sd * .285, -1.05, zt + .125), (.05, .2, .05), BLACK, 'Rubber', r=.018)
def board_foot(s, M, z, col, trim, acc):
    """Snowboard boot in a strap binding, toe along local +Y."""
    s.lathe([(0, 0), (.26, 0), (.26, .035), (.2, .05), (0, .05)], (56, 58, 64), 'Metal', 28, c=(0, .06, z), M=M).rbox((0, .08, z + .055), (.44, .98, .05), (40, 42, 48), 'SmoothPlastic', r=.02, M=M); [s.rbox((sd * .222, -.02, z + .12), (.035, .66, .15), (52, 54, 61), 'Metal', r=.012, M=M) for sd in (-1, 1)]; z0 = z + .10; s.warp = lean(z0 + .32, M, .48, .14)
    P = shell([(-.42, .15, z0, z0 + .40, 2.4), (-.32, .205, z0, z0 + .52, 2.5), (-.1, .215, z0, z0 + .55, 2.5), (.14, .22, z0, z0 + .46, 2.5), (.40, .24, z0, z0 + .36, 2.5), (.62, .22, z0, z0 + .29, 2.5), (.75, .13, z0 + .03, z0 + .21, 2.3)], 16, 20); P = np.concatenate([P[:1].mean(1, keepdims=True).repeat(20, 1), P, P[-1:].mean(1, keepdims=True).repeat(20, 1)]); s.grid(P, col, 'Leather', M, wrap=True, flip=True, sharp=80)
    s.grid(np.array([[(p[0] * f, p[1] * (1 + (f - 1) * .5), zz) for p in np.array([(.0 + .235 * math.cos(x) * (1 if math.sin(x) < 0 else 1.06), .16 + .60 * math.sin(x)) for x in np.arange(32) / 32 * TAU])] for f, zz in ((.9, z0 - .01), (1.0, z0), (1.02, z0 + .07), (.97, z0 + .10))]), (30, 31, 35), 'Rubber', M, wrap=True, sharp=60)
    lb = Limb([(z0 + .24, .225, .285, 0, -.085, 2.3), (z0 + .5, .225, .275, 0, -.06, 2.3), (z0 + .8, .235, .285, 0, -.03, 2.25), (z0 + 1.02, .245, .295, 0, -.01, 2.25)], 14, 24).folds(.012, 5, 3, 81); C = cuffed(lb.P, .14, .02, .14); s.grid(C, col, 'Leather', M, wrap=True, sharp=80)
    for i in range(5): y = .235 - .012 * i; zz = z0 + .47 + i * .105; s.pipe([(-.11, y - .03, zz), (0, y + .012 + (.03 if i == 0 else 0), zz + .02), (.11, y - .03, zz + .045)], .011, trim, 'Fabric', n=4, smooth=2, M=M)
    s.lathe([(0, 0), (.06, 0), (.062, .02), (.05, .035), (0, .037)], (30, 31, 36), 'Rubber', 18, M=(np.asarray(M[0]) @ rot('x', -math.pi / 2 + .1), np.asarray(M[0]) @ np.array([0, .275, z0 + .80]) + M[1]))
    s.warp = lean(z0 + .32, M, .62, .14); n = 15; a = np.linspace(-1.12, 1.12, n) - math.pi / 2; G = []      # highback
    for off in (0, .035): G.append(np.array([[((.243 + off) * math.cos(x) * (1 - .04 * v), -.065 + (.312 + off) * math.sin(x) + .05 * v, z0 + .06 + v * (.92 - .30 * abs(x + math.pi / 2) ** 2.2)) for x in a] for v in np.linspace(0, 1, 9)]))
    s.grid(G[1], acc, 'SmoothPlastic', M, refl=.05, sharp=70); s.grid(G[0], (40, 42, 48), 'SmoothPlastic', M, flip=True, sharp=70); rim = lambda i: np.stack([G[0][i], G[1][i]], 1); s.grid(np.stack([G[0][-1], G[1][-1]]), acc, 'SmoothPlastic', M, flip=True); [s.grid(np.stack([G[0][:, j], G[1][:, j]]), acc, 'SmoothPlastic', M, flip=j > 0) for j in (0, n - 1)]
    for y, zz, w, wd, hh in ((.12, z0 + .30, .238, .17, .33), (.50, z0 + .12, .25, .13, .24)): band(s, lambda x, w=w, hh=hh: (w * math.cos(x), hh * max(math.sin(x), -.3)), -.15, math.pi + .15, wd, (44, 46, 53), 'Rubber', (0, y, zz), tilt=-.25, th=.03, M=M); s.rbox((.15, y - .05, zz + hh * .80), (.13, .10, .045), acc, 'SmoothPlastic', r=.015, M=M); s.rbox((-.19, y - .03, zz + hh * .58), (.05, .11, .13), STEEL, 'Metal', r=.014, M=M)
    s.warp = None

SKIS = {1: dict(L=5.6, w=.5, waist=.82, up=.32, twin=.1), 2: dict(L=5.9, w=.48, waist=.7, up=.34, twin=.05), 3: dict(L=6.3, w=.74, waist=.84, up=.62, twin=.45), 4: dict(L=5.6, w=.56, waist=.8, up=.6, twin=1), 5: dict(L=6.2, w=.52, waist=.7, up=.38, twin=.08), 6: dict(L=6.5, w=.54, waist=.66, up=.42, twin=.1), 7: dict(L=6.6, w=.64, waist=.7, up=.6, twin=.5)}
SKI_LOOK = {1: ((176, 40, 36), (226, 226, 228), (60, 62, 70), (176, 40, 36), None), 2: ((24, 44, 92), (32, 46, 84), (24, 26, 34), (232, 176, 44), None), 3: ((40, 78, 112), (228, 232, 236), (58, 88, 118), (120, 190, 222), None), 4: ((48, 40, 84), (40, 38, 52), (30, 30, 36), (244, 96, 140), None),
            5: ((24, 24, 28), (28, 28, 32), (24, 24, 28), (240, 110, 34), None), 6: ((20, 26, 34), (30, 33, 40), (22, 24, 30), (70, 206, 236), (96, 226, 255)), 7: ((22, 20, 46), (34, 32, 56), (24, 22, 40), (120, 240, 200), (120, 255, 214))}
BOARDS = {1: dict(L=5.1, w=1.16, waist=.84, up=.36, twin=1), 2: dict(L=4.9, w=1.18, waist=.84, up=.44, twin=1), 3: dict(L=5.8, w=1.36, waist=.82, up=.66, twin=.3), 4: dict(L=5.7, w=1.12, waist=.7, up=.36, twin=.4), 5: dict(L=5.3, w=1.2, waist=.8, up=.46, twin=1), 6: dict(L=5.5, w=1.2, waist=.76, up=.46, twin=.9), 7: dict(L=5.7, w=1.26, waist=.76, up=.56, twin=.8)}
BOARD_LOOK = {1: ((60, 96, 140), (120, 92, 64), (196, 160, 110), (60, 96, 140), None), 2: ((222, 96, 52), (70, 58, 56), (232, 220, 196), (222, 96, 52), None), 3: ((92, 62, 120), (74, 72, 88), (200, 196, 214), (150, 104, 176), None), 4: ((196, 36, 48), (38, 38, 44), (226, 226, 230), (196, 36, 48), None),
              5: ((60, 36, 104), (34, 32, 42), (120, 96, 170), (126, 78, 196), None), 6: ((24, 28, 26), (30, 32, 34), (164, 214, 40), (156, 206, 40), (190, 255, 60)), 7: ((20, 20, 44), (32, 34, 54), (90, 230, 200), (64, 200, 190), (90, 255, 214))}
@group
def gear():
    np.save(f'{CACHE}/tex_topsheets.npy', topsheets())
    for i, d in SKIS.items():
        base, boot, trim, acc, glow = SKI_LOOK[i]; s = B(f'Ski_{i}', ao=.5, floor=.5); z = plank(s, d['L'], d['w'], d['waist'], .17, .1 + .07 * d['twin'], d['up'], d['twin'], .085, base, (30, 31, 35), f'Ski_{i}', glow)(0); ski_binding(s, z - .005, (46, 48, 55), acc); ski_boot(s, z + .125, boot, trim, acc)
    for i, d in BOARDS.items():
        base, boot, trim, acc, glow = BOARD_LOOK[i]; s = B(f'Board_{i}', ao=.6, floor=.5); z = plank(s, d['L'], d['w'], d['waist'], .2, .2 if d['twin'] > .5 else .15, d['up'], d['twin'], .10, base, (34, 35, 40), f'Board_{i}', glow, nx=8)(0)
        for y, a in ((1.0, .24), (-1.0, -.14)): board_foot(s, (rot('z', -math.pi / 2 + a), np.array([-.10, y, z - .012])), 0, boot, trim, acc)      # regular stance: left foot forward, toes to the right of travel
    s = B('Pole', ao=.4); s.lathe([(0, -3.10), (.012, -3.08), (.03, -2.96), (.032, -2.4), (.042, -.3)], (150, 156, 166), 'Metal', 12).lathe([(.036, -2.86), (.17, -2.83), (.185, -2.80), (.05, -2.74), (.036, -2.70)], (32, 33, 38), 'Rubber', 20).lathe([(.05, -.34), (.066, -.30), (.062, -.18), (.072, -.06), (.066, .08), (.078, .17), (.088, .21), (.075, .25), (0, .262)], (34, 36, 42), 'Rubber', 16); [s.lathe([(.0425, z), (.0432, z + .002), (.0432, z + .10), (.0425, z + .102)], c, 'SmoothPlastic', 12) for z, c in ((-.9, (214, 60, 48)), (-1.05, (236, 236, 238)))]; s.pipe([(0, -.05, .2), (.03, -.17, .08), (.07, -.24, -.12), (.03, -.22, -.26), (-.04, -.16, -.12), (-.02, -.08, .12)], .016, (46, 48, 55), 'Fabric', n=6, smooth=4)

# ---- topsheet artwork, drawn at double size
def fractal(h, w, beta, seed, lo=0, sx=1.0):
    r = np.random.default_rng(seed); f = np.hypot(np.fft.fftfreq(h)[:, None] * h / max(h, w), np.fft.rfftfreq(w)[None] * w / max(h, w) / sx); f[0, 0] = 1; a = f ** -beta; a[f < lo] = 0; a[0, 0] = 0; z = np.fft.irfft2(a * np.exp(2j * np.pi * r.random(f.shape)), s=(h, w)); return z / z.std()
def ramp(x, stops): x = np.clip(x, 0, 1); p = [q for q, _ in stops]; return np.stack([np.interp(x, p, [c[k] / 255 for _, c in stops]) for k in range(3)], -1)
def over(img, col, a): a = np.clip(a, 0, 1)[..., None]; return img * (1 - a) + np.array(col, float) / 255 * a
def ridge(x, seed, rough=1.0): r = np.random.default_rng(seed); return sum(a * np.abs(((x * f + p) % 1) * 2 - 1) for f, a, p in zip((1.3, 2.7, 5.3, 11, 23, 47), np.array((.42, .27, .16, .08, .045, .025)) * rough, r.random(6)))
def text(img, words, x, y, size, col, a=1.0, rotate=90, spacing=0, squash=1.0):
    from PIL import Image, ImageDraw, ImageFont
    f = ImageFont.load_default(size); t = (' ' if not spacing else '\u2009' * spacing).join(words) if spacing else words; b = f.getbbox(t); m = Image.new('L', (b[2] + 8, b[3] + 8)); ImageDraw.Draw(m).text((4, 0), t, fill=255, font=f, stroke_width=size // 26); m = m.rotate(rotate, expand=True); m = m.resize((m.width, max(4, int(m.height * squash))), Image.LANCZOS); y = min(max(y, m.height * .55 + 10), img.shape[0] - m.height * .55 - 10); q = np.asarray(m) / 255.; h, w = q.shape; y0, x0 = int(y - h / 2), int(x - w / 2); H, W = img.shape[:2]; ya, xa, yb, xb = max(y0, 0), max(x0, 0), min(y0 + h, H), min(x0 + w, W); full = np.zeros((H, W)); full[ya:yb, xa:xb] = q[ya - y0:yb - y0, xa - x0:xb - x0]; return over(img, col, full * a)
def night(X, T_, h, w, seed, cols, sharp=1.0):
    """Aurora over a dark ridge, nose up."""
    img = ramp(T_, [(0, (10, 14, 34)), (.5, (14, 24, 58)), (1, (6, 8, 24))]); st = np.random.default_rng(seed).random((h, w)); img = over(img, (235, 240, 255), (st > .9985) * 1.0 + (st > .996) * .35)
    for k, c in enumerate(cols): n = fractal(h, 8, 1.6, seed + k)[:, :1] * .22 + fractal(h, w, 1.8, seed + 20 + k) * .07; cx = -.5 + k * .5 + n + .35 * np.sin(T_ * 7 + k * 2); d = (X - cx); ray = .72 + .28 * fractal(h, w, .8, seed + 40 + k, sx=.12); g = np.where(d > 0, np.exp(-(d / .55) ** 1.2), np.exp(-(d / .10) ** 2)) * smoothstep(.16, .42, T_) * smoothstep(1.02, .8, T_) * np.clip(ray, 0, 1.4); img = 1 - (1 - img) * (1 - np.clip(g, 0, 1)[..., None] * np.array(c) / 255 * .95)
    for k, (b, c) in enumerate(((.20, (26, 40, 74)), (.13, (14, 22, 46)), (.07, (6, 9, 20)))): hgt = b + .14 * ridge((X + 1) * .32 + k, seed + 60 + k); img = over(img, c, smoothstep(.002, -.002, T_ - hgt))
    return img
def alpine(X, T_, h, w, seed, sky, layers, sn):
    img = ramp(T_, sky); img = over(img, (255, 244, 224), .85 * np.exp(-(((X - .25) / .42) ** 2 + ((T_ - .74) / .06) ** 2) ** 1.5)); g = fractal(h, w, 1.5, seed + 5)
    for k, (b, amp, c) in enumerate(layers): hh = b + amp * ridge((X + 1) * .42 + k * .37, seed + k); d = T_ - hh; img = over(img, c, smoothstep(.0015, -.0015, d)); img = over(img, sn, smoothstep(.0015, -.0015, d) * smoothstep(-.075, -.01, d + .022 * g) * (.95 - .22 * k) * (fractal(h, w, 1.1, seed + 9 + k, sx=.5) > -.55 + 0 * d)); img = over(img, layers[min(k + 1, len(layers) - 1)][2], .35 * smoothstep(-.05, -.2, d))
    return img
def topsheets():
    out = np.zeros((TW, TW, 3), np.uint8)
    for name, (x0, y0, w0, h0) in RECTS.items():
        w, h = w0 * 2, h0 * 2; X, Y = np.meshgrid(np.linspace(-1, 1, w), np.linspace(0, 1, h)); T_ = 1 - Y; kind, i = name.split('_'); i = int(i); asp = (BOARDS if kind == 'Board' else SKIS)[i]; asp = asp['L'] / asp['w'] / 2; U = X; V = (T_ - .5) * 2 * asp      # U, V in half widths
        carbon = lambda s_, a, b: (lambda q: (np.array(a) / 255)[None, None] * q[..., None] + (np.array(b) / 255)[None, None] * (1 - q[..., None]))(.5 + .5 * np.sin((U * s_) * math.pi) * np.sin((V * s_) * math.pi) * np.where((np.floor(U * s_) + np.floor(V * s_)) % 2 == 0, 1, -1)); size = lambda k: int(k * w / 292)
        if kind == 'Ski':
            if i == 1: img = np.ones((h, w, 3)) * np.array((190, 34, 30)) / 255; img = over(img, (236, 232, 224), (np.abs(U) < .30 - .12 * T_) * 1.0); img = over(img, (24, 28, 44), (np.abs(U) < .12 - .05 * T_) * 1.0); img = over(img, (236, 232, 224), (np.abs(np.abs(U) - .66) < .035) * 1.0); img = text(img, 'SUMMIT  ONE', w / 2, h * .27, size(66), (236, 232, 224), 1, squash=.5);
            if i == 2: d = V * .55 + np.abs(U) * .9; img = ramp(T_, [(0, (14, 26, 62)), (.6, (22, 52, 112)), (1, (10, 18, 46))]); img = over(img, (238, 176, 38), smoothstep(.02, 0, np.abs(((d * .5) % 1) - .5) - .16) * smoothstep(.30, .55, T_) * smoothstep(1.02, .6, T_)); img = over(img, (250, 240, 214), smoothstep(.02, 0, np.abs(((d * .5) % 1) - .74) - .018) * smoothstep(.3, .5, T_)); img = np.where((T_ < .3)[..., None], img * .6 + .4 * carbon(9, (40, 60, 110), (12, 20, 44)), img); img = text(img, 'CARVER GS', w / 2, h * .80, size(104), (244, 240, 230), squash=.5)
            if i == 3: img = alpine(U * .8, T_, h, w, 31, [(0, (120, 176, 210)), (.55, (160, 206, 230)), (.8, (236, 240, 240)), (1, (110, 170, 214))], [(.46, .20, (104, 150, 184)), (.30, .20, (62, 106, 146)), (.10, .18, (26, 56, 88))], (246, 250, 253)); img = text(img, 'DRIFT', w * .5, h * .24, size(150), (248, 250, 252), .95, squash=.5)
            if i == 4: a = fractal(h, w, 2.8, 41); b = fractal(h, w, 2.8, 42); f = np.sin(a * 1.5 + 2 * np.sin(b * 1.3 + V * .25)) * .5 + .5; img = ramp(f, [(0, (34, 26, 66)), (.22, (232, 60, 122)), (.42, (250, 128, 96)), (.6, (252, 214, 92)), (.78, (54, 200, 180)), (1, (28, 40, 92))]); img = over(img, (18, 14, 34), smoothstep(.06, .02, np.abs(((f * 6) % 1) - .5)) * .5); img = text(img, 'TWIN', w * .5, h * .25, size(170), (255, 252, 244), .96, squash=.5)
            if i == 5: g = fractal(h, w, 2.9, 51) + .25 * V / asp; c = np.abs(((g * 2.6) % 1) - .5); img = np.ones((h, w, 3)) * .075; img = img + .02 * carbon(10, (255, 255, 255), (0, 0, 0)); col = ramp(T_, [(0, (120, 26, 18)), (.4, (232, 72, 24)), (.75, (252, 150, 40)), (1, (255, 214, 110))]); a = (smoothstep(.075, .045, c) * .95)[..., None]; img = img * (1 - a) + col * a; img = text(img, 'BURNLINE', w / 2, h * .80, size(120), (250, 244, 236), squash=.5)
            if i == 6: img = carbon(11, (48, 54, 64), (18, 21, 27)); lane = np.abs(U - .55 * np.sign(np.sin(V * 1.1))) ; img = over(img, (84, 224, 252), .95 * smoothstep(.05, .03, lane) + .5 * np.exp(-(lane / .16) ** 2)); d = np.abs(((V * .55 + np.abs(U) * .8) % 1) - .5); img = over(img, (14, 60, 84), .6 * (d < .12)); img = text(img, 'VOLT', w * .5, h * .25, size(165), (222, 246, 255), squash=.5)
            if i == 7: img = night(U, T_, h, w, 70, [(40, 255, 176), (60, 170, 255), (196, 84, 255)]); img = text(img, 'AURORA', w * .5, h * .82, size(124), (226, 255, 246), .9, squash=.5)
        else:
            if i == 1: gr = fractal(h, w, 1.2, 81, sx=9); ring = np.sin((U * 5 + gr * .7 + .15 * np.sin(V * 2)) * 5); img = ramp(.5 + .22 * ring + .13 * fractal(h, w, .7, 82, sx=14), [(0, (128, 84, 50)), (.5, (186, 136, 88)), (1, (218, 176, 126))]); img = over(img, (44, 92, 146), (np.abs(U - .42) < .13) * .94); img = over(img, (238, 236, 228), (np.abs(U - .20) < .035) * .94); img = text(img, 'FIRST TRACKS', w * .40, h * .5, size(40), (56, 36, 24), .85)
            if i == 2: f = V * .8 + .35 * np.sin(U * 2.2 + 1) + .18 * np.sin(U * 5); k = np.floor(f * 1.7).astype(int) % 5; pal = np.array([(226, 92, 48), (240, 158, 66), (244, 226, 190), (58, 116, 128), (32, 52, 68)]) / 255.; img = pal[k] * (1 + .04 * fractal(h, w, .6, 83))[..., None]; img = over(img, (250, 214, 120), 1.0 * (np.hypot(U, V - asp * .42) < .46)); img = over(img, (226, 92, 48), 1.0 * (np.hypot(U, V - asp * .42) < .34)); img = text(img, 'SWELL', w * .5, h * .72, size(110), (30, 40, 52), .92, 0)
            if i == 3: img = alpine(U, T_, h, w, 91, [(0, (92, 70, 130)), (.5, (214, 130, 140)), (.72, (250, 196, 150)), (1, (120, 110, 176))], [(.42, .16, (134, 104, 158)), (.24, .17, (92, 68, 124)), (.06, .15, (44, 34, 72))], (252, 236, 232)); img = text(img, 'POWDER DAWN', w * .5, h * .93, size(34), (255, 244, 236), .95, 0)
            if i == 4: img = np.ones((h, w, 3)) * np.array((232, 233, 236)) / 255; d = V * .5 + U * .5; img = over(img, (192, 26, 40), 1.0 * (np.abs(d) < .55)); img = over(img, (26, 28, 36), 1.0 * (np.abs(d - .72) < .09)); img = over(img, (26, 28, 36), 1.0 * (np.abs(d + .72) < .09)); img = over(img, (192, 26, 40), 1.0 * (np.abs(np.abs(d) - 1.55) < .22)); img = text(img, 'APEX', w * .5, h * .5, size(120), (250, 250, 252), 1, 26); img = img * (1 - .05 * (fractal(h, w, .6, 84) > 1)[..., None])
            if i == 5: a, b = fractal(h, w, 2.7, 95), fractal(h, w, 2.7, 96); f = .5 + .5 * np.sin(a * 1.8 + 1.6 * np.sin(b * 1.6)); img = ramp(f, [(0, (12, 10, 26)), (.35, (50, 26, 104)), (.6, (132, 62, 206)), (.8, (214, 150, 250)), (1, (246, 236, 255))]); v = smoothstep(.05, .0, np.abs(f - .72)); img = over(img, (255, 214, 130), v * .7); img = text(img, 'MARROW', w * .5, h * .5, size(96), (250, 246, 255), .95)
            if i == 6: g = fractal(h, w, 3.0, 97); c = np.abs(((g * 3.0) % 1) - .5); img = carbon(13, (40, 45, 42), (16, 19, 18)); img = over(img, (182, 240, 52), smoothstep(.05, .028, c) * .92); img = over(img, (182, 240, 52), .16 * smoothstep(-.4, 1.6, g)); img = text(img, 'VENOM', w * .5, h * .5, size(120), (240, 255, 214), .97)
            if i == 7: img = night(U, T_, h, w, 170, [(70, 255, 214), (64, 200, 255), (150, 120, 255)]); img = text(img, 'NORTHERN', w * .5, h * .965, size(38), (220, 255, 246), .9, 0)
        sc = np.random.default_rng(i + 7); wear = np.zeros((h, w))
        for _ in range(26): y, x, l, a = sc.integers(0, h), sc.integers(0, w), sc.integers(10, 60), sc.normal(1.4, .3); yy = (y + np.arange(l) * math.sin(a)).astype(int) % h; xx = (x + np.arange(l) * math.cos(a)).astype(int) % w; wear[yy, xx] = sc.uniform(.1, .35)
        img = over(img, (240, 240, 244), wear); img = img * (1 - .16 * smoothstep(.86, 1, np.abs(X)))[..., None] * (1 + .012 * fractal(h, w, .3, i + 3))[..., None]
        out[y0:y0 + h0, x0:x0 + w0] = (np.clip(img, 0, 1).reshape(h0, 2, w0, 2, 3).mean((1, 3)) * 255 + .5).astype(np.uint8)
    out[:, 1022:] = out[:, 1021:1022]; return out

# ================================================================ jumps, rails, gates, signs
KICK = [(14, 15, 3.0), (21, 19, 5.6), (30, 24, 9.4)]    # length, width, lip height: the same numbers drive the physics (shared/Features.luau)
def flag(s, x, y, z, w, h, col, sd=1, pole=None, amp=.16, seed=0):
    """Waving cloth, pole edge at x, both sides drawn."""
    u, v = np.meshgrid(np.linspace(0, 1, 13), np.linspace(0, 1, 7)); d = amp * np.sin(u * 5.5 + v * 1.1 + seed) * u ** .7; s.grid(np.stack([x + sd * w * u * .97, y + d, z - h * v - .10 * h * np.sin(u * 3) * u], -1), col, 'Fabric', two=1, sharp=80)
@group
def park():
    for k, (L, W, H) in enumerate(KICK):
        s = B(f'Kicker_{k + 1}', ao=4, seed=k); n, m = 30, 22; t = np.linspace(0, 1, n); u = np.linspace(-1, 1, m + 1); prof = H * t ** 1.75; rg = fractal(n, m + 1, 1.2, k + 5) * .02; P = np.array([[(x * W / 2, y * L, z + .02) for x in u] for y, z in zip(t, prof)]); P[2:-1, 2:-2, 2] += rg[2:-1, 2:-2]
        blue = lambda i, j: (78, 128, 206) if i == n - 3 else SNOW; s.grid(P, blue, 'Snow', flip=False, sharp=180); w = np.array([0, .04, .10, .3, .6, 1.0]); dz = np.array([0, .02, .10, .34, .66, 1.0])
        for sd in (-1, 1):      # shovelled shoulders with a rounded edge
            Q = np.array([[(sd * (W / 2 + a * (1.4 + z * .62)), y * L + .0, (z + .02) - b * (z + 2.4)) for a, b in zip(w, dz)] for y, z in zip(t, prof)]); Q[:, 1:, 2] += .10 * fractal(n, 6, 1.0, 40 + k + sd)[:, 1:] * np.minimum(1, prof / 1.5)[:, None]; s.grid(Q, SNOW, 'Snow', flip=sd < 0, sharp=70)
        b = np.array([(0, 0), (.06, .05), (.10, .3), (-.1, .6), (-.35, 1.0)]); G = np.array([[(x * (W / 2 + q * .62 * H + 1.4 * q), L + a * 1.4, H + .02 - q * (H + 2.4)) for x in u] for a, q in b]); G[1:, :, 1] += .10 * fractal(5, m + 1, .9, 60 + k)[1:]; s.grid(G, SNOWB, 'Snow', flip=True, sharp=70)
        for sd in (-1, 1): x = sd * (W / 2 + 1.0); s.tube((x, L - .7, H - 2.4), (x + sd * .05, L - .7, H + 4.4), .075, .05, (206, 168, 96), 'Wood', 10); flag(s, x, L - .7, H + 4.2, 2.2, 1.3, (220, 70, 40), sd, seed=sd)
    s = B('Rail', ao=2.5); R = (196, 52, 40)
    s.pipe([(-.42, -1.8, 1.2), (-.42, -1.2, 2.2), (-.42, -.2, 2.82), (-.42, 1.4, 2.84), (-.42, 20, 2.84), (-.42, 39, 2.84), (-.42, 40, 2.76), (-.42, 40.5, 2.3)], .16, R, 'Metal', n=14); s.pipe([(.42, -1.8, 1.2), (.42, -1.2, 2.2), (.42, -.2, 2.82), (.42, 1.4, 2.84), (.42, 20, 2.84), (.42, 39, 2.84), (.42, 40, 2.76), (.42, 40.5, 2.3)], .16, R, 'Metal', n=14)
    for y in (3, 12, 20, 28, 37): s.rbox((0, y, 2.58), (1.3, .22, .16), DARK, 'Metal'); [s.tube((sd * .42, y, 2.6), (sd * .95, y, -1.2), .10, .10, DARK, 'Metal', 12) for sd in (-1, 1)]; s.rbox((0, y, .9), (1.7, .14, .14), DARK, 'Metal')
    yy = np.linspace(-9, 0, 16); q = 2.86 * ((yy + 9) / 9) ** 1.6 - .5 * (1 - (yy + 9) / 9); s.grid(np.array([[(x * (1.9 + .5 * e), y, z - .02 * abs(x) - e * (z + 1.8)) for x, e in ((-1, 1), (-1.0, .45), (-1, .08), (-.94, 0), (-.4, 0), (.4, 0), (.94, 0), (1, .08), (1.0, .45), (1, 1))] for y, z in zip(yy, q)]), SNOW, 'Snow', flip=False, sharp=70); s.grid(np.array([[(x, yb, z) for x in np.linspace(-1.9 - e, 1.9 + e, 5)] for yb, z, e in ((0, 2.82, 0), (.12, 2.6, 0), (.2, -1.8, .4))]), SNOWB, 'Snow', flip=True)
    for nm, a, wd in (('StartGate', (24, 92, 178), 'START'), ('FinishGate', (188, 34, 44), 'FINISH')): gantry(nm, a, wd)
    for nm, c in (('GateRed', (206, 34, 44)), ('GateBlue', (30, 84, 196))):
        s = B(nm, ao=1.5); [s.lathe([(.085, -3), (.085, .2), (.10, .22), (.10, .62), (.075, .66), (.07, 7.0), (.05, 7.08), (0, 7.1)], c, 'SmoothPlastic', 14, c=(x, 0, 0), refl=.05) for x in (-1.9, 1.9)]
        u, v = np.meshgrid(np.linspace(-1, 1, 15), np.linspace(0, 1, 9)); G = np.stack([1.86 * u, .22 * np.cos(u * 1.57) * np.sin(v * 2.4 + 1) + .05 * np.sin(u * 7 + v * 4), 6.7 - 3.0 * v - .12 * np.cos(u * 1.57) * (1 - v)], -1); s.grid(G, lambda i, j: (238, 238, 240) if 3 <= i <= 4 and 3 <= j <= 10 else c, 'Fabric', two=1, sharp=80); [s.rbox((sd * 1.88, 0, z), (.16, .2, .12), BLACK, 'Rubber') for sd in (-1, 1) for z in (6.6, 3.8)]; [s.lathe([(.65, -.6), (.42, .02), (.2, .16), (.09, .2)], SNOW, 'Snow', 14, c=(x, 0, 0), sharp=80) for x in (-1.9, 1.9)]
    s = B('PisteMarker', ao=1.5); s.lathe([(.075, -3), (.075, 5.95), (.09, 5.97)], (206, 168, 96), 'Wood', 12); s.lathe([(0, 5.94), (.9, 5.96), (.92, 6.0), (.92, 6.02), (.9, 6.06), (0, 6.08)], (235, 235, 236), 'SmoothPlastic', 32, M=(rot('x', math.pi / 2), np.array([0, 6.14, 6.8])), tint=1, refl=.05); s.lathe([(.88, 6.055), (.88, 6.09), (.80, 6.09), (.80, 6.055)], (250, 250, 250), 'SmoothPlastic', 32, M=(rot('x', math.pi / 2), np.array([0, 6.14, 6.8])))
    s.lathe([(.083, 1.6), (.083, 2.6)], (235, 235, 236), 'SmoothPlastic', 12, tint=1); s.lathe([(1.1, -.55), (.75, -.12), (.4, .14), (.14, .24), (.07, .25)], SNOW, 'Snow', 18, sharp=80)
    s = B('TrailSign', ao=2.5, seed=4); wood = (124, 88, 60)
    for x in (-4.6, 4.6): s.lathe([(.32, -4), (.30, 4), (.27, 9.3), (.20, 9.5), (0, 9.55)], wood, 'Wood', 16, c=(x, 0, 0)); s.ball((x, 0, 9.6), .42, SNOW, 'Snow', 2, sq=(1, 1, .55))
    for i, z in enumerate((8.05, 7.2, 6.35, 5.5)): s.rbox((.04 * (-1) ** i, .34, z), (10.7 + .12 * (i % 2), .26, .80), mix((108, 74, 50), (132, 94, 62), i / 3), 'WoodPlanks', r=.06)
    s.rbox((0, .44, 6.78), (9.6, .18, 2.7), (58, 42, 32), 'Wood', r=.04); snow_cap(s, 0, .2, 8.42, 10.9, .9, .42, 9); [s.lathe([(0, 0), (.09, .0), (.09, .05), (0, .07)], STEEL, 'Metal', 10, M=(rot('x', -math.pi / 2), np.array([sx * 4.6, .47, z]))) for sx in (-1, 1) for z in (8.05, 5.5)]
    s = B('Net', ao=1.5); O = (224, 104, 30); [s.lathe([(.07, -2), (.065, 5.1), (0, 5.14)], (230, 200, 60), 'SmoothPlastic', 10, c=(x, 0, 0)) for x in (-6, 0, 6)]; sag = lambda x, z: .10 * math.sin(abs(x) / 6 * math.pi) * (z / 5) + 0
    for z in np.linspace(.3, 4.8, 10): s.pipe([(x, .05 + .10 * math.sin(x * 1.3 + z), z - .12 * abs(math.sin(x / 6 * math.pi)) * (z / 4.8)) for x in np.linspace(-6, 6, 17)], .035 if .5 < z < 4.7 else .06, O, 'Fabric', n=4, caps=False)
    for x in np.linspace(-5.7, 5.7, 24): s.pipe([(x, .05 + .10 * math.sin(x * 1.3 + z), z - .12 * abs(math.sin(x / 6 * math.pi)) * (z / 4.8)) for z in (.3, 1.8, 3.3, 4.8)], .03, O, 'Fabric', n=4, caps=False)
def snow_cap(s, x, y, z, w, d, h, seed=0, nx=None, M=None, under=None):
    """Pillow of snow with soft rolled edges, bottom centre at (x, y, z); under(x, y) = height of a curved top below it."""
    nx = nx or int(min(28, max(8, w * 1.6))); ny = int(min(24, max(6, d * 1.6))); f = lambda n: np.sin(np.linspace(-1, 1, n) * math.pi / 2); U, V = np.meshgrid(f(nx), f(ny)); r = min(w, d, 3 * h) * .5; ex = np.minimum(1 - np.abs(U), 1) * w / 2; ey = (1 - np.abs(V)) * d / 2; e = np.clip(np.minimum(ex, ey) / r, 0, 1); q = np.sqrt(1 - (1 - e) ** 2); g = fractal(max(ny, 8), max(nx, 8), 1.7, seed + 3)[:ny, :nx]
    X, Y = U * (w / 2 + .10 * h * g), V * (d / 2 + .10 * h * g); s.grid(np.stack([x + X, y + Y, z - .04 + h * q * (1 + .13 * g) + (under(X, Y) if under else 0)], -1), SNOW, 'Snow', M, sharp=180)
def gantry(nm, a, word):
    """60 wide inflatable-free steel arch: two truss legs, printed beam, flags."""
    s = B(nm, ao=4); H = 17; al = (176, 181, 188)
    for sd in (-1, 1):
        for x, y in ((-.9, -.9), (.9, -.9), (.9, .9), (-.9, .9)): s.tube((sd * 29 + x, y, -5), (sd * 29 + x, y, H + 4), .13, .13, al, 'Metal', 12)
        for i, z in enumerate(np.arange(-2, H + 3, 2.0)):
            for (x0, y0), (x1, y1) in (((-.9, -.9), (.9, -.9)), ((.9, .9), (-.9, .9)), ((.9, -.9), (.9, .9)), ((-.9, .9), (-.9, -.9))): p, q = ((x0, y0), (x1, y1)) if i % 2 else ((x1, y1), (x0, y0)); s.tube((sd * 29 + p[0], p[1], z), (sd * 29 + q[0], q[1], z + 2.0), .06, .06, al, 'Metal', 7, False)
        s.rbox((sd * 29, 0, .6), (3.4, 3.4, 3.8), a, 'Fabric', r=.55, n=2, taper=.94); s.rbox((sd * 29, 0, .7), (3.5, 3.5, .5), (236, 236, 238), 'Fabric', r=.12); snow_cap(s, sd * 29, 0, -.9, 6.5, 6.5, .9, 5 + sd)
        s.lathe([(.09, -4), (.05, 21), (0, 21.05)], (214, 216, 220), 'Metal', 10, c=(sd * 33, 0, 0)); u, v = np.meshgrid(np.linspace(0, 1, 11), np.linspace(0, 1, 21)); s.grid(np.stack([sd * 33 + sd * 2.9 * u * (1 - .55 * v ** 3), .5 * np.sin(u * 4 + v * 6) * u, 20.6 - 14 * v + .8 * u * (1 - v) * 0], -1), lambda i, j: (238, 238, 240) if 8 < i < 11 else a, 'Fabric', two=1, sharp=80)
    s.rbox((0, 0, H + 1), (57.4, 1.7, 5.0), a, 'Fabric', r=.42, n=2); [s.rbox((0, 0, H + 1 + z), (57.5, 1.78, .3), (238, 238, 240), 'Fabric', r=.1) for z in (-2.05, 2.05)]; [s.tube((-29, y, H + 3.7), (29, y, H + 3.7), .12, .12, al, 'Metal', 10) for y in (-.8, .8)]; snow_cap(s, 0, 0, H + 3.45, 57, 1.9, .5, 8, 40)
    for y, fl in ((.90, 1), (-.90, -1)): letters(s, word, (0, y, H + 1), 2.9, (244, 244, 246), fl)
    for x in range(-24, 25, 8): s.rbox((x, 1.35, H + 4.2), (.9, .5, .55), BLACK, 'Metal', r=.08); s.lathe([(0, 0), (.24, 0), (.24, .04), (0, .05)], (255, 244, 214), 'Neon', 16, M=(rot('x', -math.pi / 2), np.array([x, 1.6, H + 4.2])))
    if nm == 'FinishGate':
        u, v = np.meshgrid(np.linspace(-1, 1, 57), np.linspace(0, 1, 5)); G = np.stack([28 * u, .12 * np.sin(u * 40) * v, H - 1.6 - 2.4 * v], -1); s.grid(G, lambda i, j: (26, 26, 30) if (i // 2 + j) % 2 else (240, 240, 242), 'Fabric', two=1, sharp=80)
def letters(s, word, c, h, col, face=1, mat='SmoothPlastic', depth=.12):
    """Raised lettering made by Blender's own font, reading correctly from the +Y (face 1) or -Y side."""
    cu = bpy.data.curves.new('t', 'FONT'); cu.body = word; cu.size = h * 1.38; cu.align_x = 'CENTER'; cu.align_y = 'CENTER'; cu.extrude = depth; cu.bevel_depth = .03; cu.space_character = 1.25; cu.resolution_u = 3; ob = bpy.data.objects.new('t', cu); bpy.context.scene.collection.objects.link(ob); me = ob.to_mesh(); V = np.array([v.co[:] for v in me.vertices]); F = [tuple(p.vertices) for p in me.polygons]; bpy.data.objects.remove(ob); R = np.array([[-1, 0, 0], [0, 0, 1], [0, 1, 0]]) if face > 0 else np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]]); s.add(V, F, col, mat, (R, np.array(c, float)), sharp=30)

# ================================================================ lifts
@group
def lifts():
    g, dk, yl = (158, 165, 173), (58, 63, 72), (214, 160, 40); s = B('LiftTower', ao=4); s.lathe([(1.5, -14), (1.5, .4), (1.5, .8), (1.42, .9), (1.12, .95), (1.02, 10), (.86, 22), (.74, 33.6)], g, 'Metal', 28); s.lathe([(1.12, .96), (1.36, .97), (1.36, 1.15), (1.1, 1.16)], g, 'Metal', 28); [s.tube((1.24 * math.cos(q), 1.24 * math.sin(q), 1.1), (1.24 * math.cos(q), 1.24 * math.sin(q), 1.36), .09, .09, STEEL, 'Metal', 6) for q in np.arange(12) / 12 * TAU]
    s.rbox((0, 0, 34.1), (17, 1.0, 1.0), dk, 'Metal', r=.1).rbox((0, 0, 33.3), (9, .8, .8), dk, 'Metal', r=.1); [s.rbox((sd * 3.4, 0, 33.6), (.12, 1.2, 1.5), dk, 'Metal') for sd in (-1, 1)]; s.lathe([(2.3, -.9), (1.9, .0), (1.55, .45), (1.15, .75), (1.0, .8)], SNOW, 'Snow', 24, sharp=80); snow_cap(s, 0, 0, 34.6, 16.4, 1.1, .42, 2, 22)
    for sd in (-1, 1):
        s.rbox((sd * 7.5, 0, 33.75), (.36, 6.6, .30), yl, 'Metal', r=.05); s.rbox((sd * 7.5, 0, 34.0), (.7, .8, 1.3), dk, 'Metal')
        for y in np.linspace(-2.75, 2.75, 6): s.lathe([(0, -.16), (.30, -.16), (.42, -.15), (.42, -.07), (.33, -.02), (.33, .02), (.42, .07), (.42, .15), (.30, .16), (0, .16)], (40, 41, 46), 'Rubber', 20, M=(rot('y', math.pi / 2), np.array([sd * 7.5, y, 33.1]))); s.tube((sd * 7.5 - .3, y, 33.1), (sd * 7.5 + .3, y, 33.1), .1, .1, STEEL, 'Metal', 8); s.rbox((sd * 7.5 + .24, y, 33.4), (.06, .24, .7), yl, 'Metal')
        s.rbox((sd * 6.1, .0, 35.6), (2.2, 6.4, .10), (120, 126, 134), 'DiamondPlate', r=.03); [s.tube((sd * 5.9, y, 34.4), (sd * x, y * 2.2, 35.55), .07, .07, dk, 'Metal', 8) for x in (5.2, 7.0) for y in (-1.2, 1.2)]; [s.tube((sd * x, y, 35.6), (sd * x, y, 37.2), .05, .05, yl, 'Metal', 8) for x in (5.1, 7.1) for y in (-3.1, 0, 3.1)]; [s.tube((sd * x, -3.1, z), (sd * x, 3.1, z), .05, .05, yl, 'Metal', 8) for x in (5.1, 7.1) for z in (36.5, 37.2)]
    [s.tube((-.38, -1.06 - .0 * z, z), (.38, -1.06, z), .05, .05, dk, 'Metal', 6) for z in np.arange(1.6, 33, 1.1)]; [s.tube((x, -1.06, 1.2), (x, -1.06, 35.4), .06, .06, dk, 'Metal', 8) for x in (-.4, .4)]; s.rbox((0, 1.06, 5.5), (1.5, .1, 1.5), (236, 236, 238), 'SmoothPlastic', r=.05); letters(s, '7', (0, 1.13, 5.5), 1.0, (30, 32, 38), 1, depth=.02)
    s = B('Chair', ao=2.5); s.rbox((0, 0, .05), (.34, 1.5, .42), dk, 'Metal', r=.08).tube((0, -.5, .1), (0, .5, .1), .14, .14, STEEL, 'Metal', 12); s.pipe([(0, 0, -.1), (0, .02, -1.5), (0, .22, -3.0), (0, .20, -4.6), (0, -.38, -5.9), (0, -.6, -6.6)], .13, dk, 'Metal', n=12, smooth=4); s.pipe([(-3.3, -.62, -9.0), (-3.38, -.70, -7.6), (-3.1, -.62, -6.62), (-1.5, -.6, -6.55), (0, -.6, -6.55), (1.5, -.6, -6.55), (3.1, -.62, -6.62), (3.38, -.70, -7.6), (3.3, -.62, -9.0)], .11, dk, 'Metal', n=12, smooth=5)
    for i in range(4):
        x = (i - 1.5) * 1.68; pad = lambda c, d, rx: s.rbox((0, 0, 0), d, (44, 58, 78), 'Leather', r=.11, n=2, M=(rot('x', rx), np.array(c))); pad((x, .42, -9.18), (1.58, 1.85, .30), .06); pad((x, -.52, -8.05), (1.58, .28, 1.95), .12); s.rbox((x, -.38, -7.95), (1.1, .03, .05), (30, 34, 42), 'Fabric', M=(rot('x', .12), np.zeros(3)) if False else None)
    s.rbox((0, .35, -9.42), (6.9, 1.6, .14), dk, 'Metal', r=.05); [s.tube((x, -.72, -6.6), (x, -.66, -9.4), .055, .055, dk, 'Metal', 8) for x in (-1.68, 0, 1.68)]; s.pipe([(-3.3, -.55, -7.9), (-3.32, .5, -7.75), (-3.2, 1.5, -7.85), (-2.6, 1.72, -7.9), (0, 1.74, -7.9), (2.6, 1.72, -7.9), (3.2, 1.5, -7.85), (3.32, .5, -7.75), (3.3, -.55, -7.9)], .075, yl, 'Metal', n=10, smooth=4); [s.pipe([(x, 1.74, -7.9), (x, 1.75, -9.6), (x, 1.75, -10.6)], .05, STEEL, 'Metal', n=8) for x in (-1.68, 0, 1.68)]; [s.tube((x - .62, 1.75, -10.6), (x + .62, 1.75, -10.6), .07, .07, (40, 42, 48), 'Rubber', 10) for x in (-1.68, 0, 1.68)]; snow_cap(s, 0, -.6, -6.47, 5.6, .34, .16, 3, 18)
    s = B('Gondola', ao=3); red = (176, 30, 38); s.rbox((0, 0, .15), (.5, 1.9, .5), dk, 'Metal', r=.1).tube((0, -.7, .15), (0, .7, .15), .17, .17, STEEL, 'Metal', 14); s.pipe([(0, 0, 0), (0, .05, -1.4), (0, 0, -3.2)], [.16, .15, .18], dk, 'Metal', n=14, smooth=4)
    body = lambda z0, z1, rows, k=1.0: loft([(z, w * k, d * k, 0, 0, q) for z, w, d, q in ((-10.55, 2.5, 2.2, 3.2), (-10.2, 3.05, 2.75, 3.4), (-9.4, 3.35, 3.05, 3.6), (-7.7, 3.5, 3.2, 3.8), (-6.2, 3.42, 3.12, 3.8), (-5.0, 3.15, 2.85, 3.6), (-4.2, 2.7, 2.4, 3.4), (-3.75, 2.1, 1.85, 3.0))], 60, 56)
    P, a, z = body(0, 0, 60); N = ring_normals(P); lo, hi = np.argmin(np.abs(z + 7.75)), np.argmin(np.abs(z + 5.1)); bot = np.concatenate([P[:1].mean(1, keepdims=True).repeat(56, 1), P[:lo + 1]]); top = np.concatenate([P[hi:], P[-1:].mean(1, keepdims=True).repeat(56, 1) + [0, 0, .12]]); step = np.r_[0:len(bot):3, len(bot) - 1]; s.grid(bot[step], red, 'SmoothPlastic', wrap=True, sharp=70, refl=.12); step = np.r_[0:len(top) - 1:2, len(top) - 1]; s.grid(top[step], (226, 228, 232), 'SmoothPlastic', wrap=True, sharp=70, refl=.1)
    s.grid((P - N * .05)[lo:hi + 1:4], (58, 78, 92), 'Glass', wrap=True, sharp=80, refl=.35, trans=.25); [s.pipe((P + N * .02)[lo - 1:hi + 2:3, j], .075, (38, 40, 46), 'Metal', n=6) for j in (3, 11, 17, 25, 31, 39, 45, 53)]; [s.pipe((P + N * .015)[i], .07, (38, 40, 46), 'Rubber', n=6, closed=True) for i in (lo, hi)]
    [s.pipe([(sd * 3.55, y, -9.6), (sd * 3.72, y, -8.9), (sd * 3.72, y, -7.9), (sd * 3.55, y, -7.6)], .05, STEEL, 'Metal', n=6) for sd in (-1, 1) for y in (-1.0, -.6, .6, 1.0)]; [s.rbox((sd * 3.62, 0, -9.7), (.5, 2.4, .12), STEEL, 'Metal', r=.04) for sd in (-1, 1)]; snow_cap(s, 0, 0, -3.62, 4.6, 4.1, .30, 4, 14, under=lambda X, Y: -.60 * np.clip(np.abs(X / 2.7) ** 3 + np.abs(Y / 2.4) ** 3, 0, 1.2) ** 1.1)
    s = B('LiftStation', ao=7); co = (150, 152, 156); hull = loft([(-15.6, 9.0, 1.7, 0, 15.2, 3.4), (-14.2, 10.6, 2.6, 0, 15.4, 3.6), (-8, 11.2, 2.95, 0, 15.6, 3.8), (0, 11.4, 3.0, 0, 15.7, 3.8), (8, 11.2, 2.9, 0, 15.6, 3.8), (13.5, 10.2, 2.3, 0, 15.3, 3.6), (15.6, 8.2, 1.4, 0, 14.9, 3.4)], 26, 44)[0]; hull = np.stack([hull[..., 0], hull[..., 2], hull[..., 1]], -1); hull = np.concatenate([hull[:1].mean(1, keepdims=True).repeat(44, 1), hull, hull[-1:].mean(1, keepdims=True).repeat(44, 1)]); s.grid(hull, (226, 229, 233), 'SmoothPlastic', wrap=True, flip=True, sharp=60, refl=.1)
    for sd in (-1, 1): s.rbox((sd * 11.35, 0, 15.3), (.24, 26, 2.0), (44, 60, 74), 'Glass', r=.1, refl=.35); s.rbox((sd * 11.42, 0, 16.6), (.2, 27, .32), (188, 34, 44), 'SmoothPlastic', r=.06); [s.rbox((sd * 11.45, y, 15.3), (.2, .22, 2.0), (210, 213, 218), 'Metal', r=.04) for y in np.linspace(-13, 13, 9)]
    hw = lambda Y: np.interp(Y, (-15.6, -14.2, -8, 0, 8, 13.5, 15.6), (9.0, 10.6, 11.2, 11.4, 11.2, 10.2, 8.2)); hd = lambda Y: np.interp(Y, (-15.6, -14.2, -8, 0, 8, 13.5, 15.6), (16.8, 17.9, 18.45, 18.6, 18.4, 17.5, 16.2)); snow_cap(s, 0, 0, 0, 19.4, 28.6, 1.25, 7, 30, under=lambda X, Y: 15.4 + (hd(Y) - 15.4) * np.maximum(1 - np.abs(X / hw(Y)) ** 3.7, .02) ** (1 / 3.7)); s.lathe([(5.2, 11.9), (7.3, 11.95), (7.6, 12.05), (7.45, 12.3), (7.6, 12.55), (7.3, 12.65), (5.2, 12.7)], yl, 'Metal', 48); [s.rbox((0, 0, 12.3), (.6, 12.6, .3), yl, 'Metal', M=(rot('z', q), np.zeros(3))) for q in (0, math.pi / 3, 2 * math.pi / 3)]; s.lathe([(0, 11.6), (1.2, 11.6), (1.2, 13.2), (0, 13.2)], dk, 'Metal', 24)
    for y in (-9, 9): s.lathe([(2.5, -12), (2.5, .5), (2.3, .8), (1.55, .85), (1.35, 12.4), (2.4, 13.4)], co, 'Concrete', 28, c=(0, y, 0)); s.lathe([(3.8, -.5), (3.2, .3), (2.4, .8)], SNOW, 'Snow', 24, c=(0, y, 0), sharp=80)
    s.rbox((13.6, -9, -.5), (7.4, 8.8, 2.6), (120, 118, 116), 'Concrete', r=.12); [s.rbox((13.6, -9, z), (6.4, 7.8, .96), mix((124, 86, 58), (142, 102, 70), (i * 7 % 5) / 4), 'WoodPlanks', r=.10) for i, z in enumerate(np.arange(1.3, 8.4, .94))]; s.rbox((13.6, -5.05, 5.3), (4.4, .22, 2.9), (56, 72, 84), 'Glass', r=.05, refl=.35); s.rbox((13.6, -5.16, 5.3), (4.0, .1, 2.6), (255, 196, 112), 'Neon', r=.03); [s.rbox((13.6 + x, -4.98, 5.3), (.18, .24, 3.1), (70, 50, 38), 'Wood') for x in (-2.25, 0, 2.25)]; [s.rbox((13.6, -4.98, z), (4.7, .26, .2), (70, 50, 38), 'Wood') for z in (3.8, 6.8)]; s.rbox((13.6, -9, 8.75), (8.0, 9.4, .4), (64, 48, 38), 'WoodPlanks', r=.08); snow_cap(s, 13.6, -9, 8.95, 8.2, 9.6, 1.15, 12)
    [s.tube((sd * 5.5, y, -2), (sd * 5.5, y, 4.2), .11, .11, yl, 'Metal', 10) for sd in (-1, 1) for y in (15, 18, 21)]; [s.tube((sd * 5.5, 15, z), (sd * 5.5, 21, z), .09, .09, yl, 'Metal', 10) for sd in (-1, 1) for z in (2.4, 4.2)]

# ================================================================ buildings
def window(s, c, w, h, ax, sd, warm=(255, 188, 104)):
    """Framed, lit window with sill and snow; ax 'x' faces +-X, 'y' faces +-Y."""
    R = rot('z', {('y', 1): 0, ('y', -1): math.pi, ('x', 1): -math.pi / 2, ('x', -1): math.pi / 2}[(ax, sd)]); M = (R, np.array(c, float)); fr = (74, 52, 39)
    s.rbox((0, .10, 0), (w, .08, h), warm, 'Neon', r=.02, M=M); [s.rbox((x, .08, 0), (.26, .42, h + .5), fr, 'Wood', M=M) for x in (-w / 2, w / 2)]; [s.rbox((0, .08, z), (w + .5, .42, .28), fr, 'Wood', M=M) for z in (-h / 2, h / 2)]; s.rbox((0, .1, 0), (.14, .24, h), fr, 'Wood', M=M).rbox((0, .1, h * .12), (w, .24, .14), fr, 'Wood', M=M).rbox((0, .34, -h / 2 - .22), (w + .9, .9, .22), fr, 'Wood', M=M); snow_cap(s, 0, .38, -h / 2 - .11, w + .8, .75, .30, int(abs(c[0] * 3 + c[1])) % 50, M=M)
    for sx in (-1, 1): s.rbox((sx * (w / 2 + .95), .06, 0), (1.35, .16, h + .3), (96, 40, 34), 'WoodPlanks', r=.04, M=M)
def lodge(name, W, L, H, seed):
    s = B(name, ao=7, seed=seed); r = s.r; st, dark = (122, 119, 116), (74, 52, 39); s.rbox((0, 0, -3.2), (W + 1.6, L + 1.6, 9.4), st, 'Cobblestone', r=.35); [s.rbox((0, sd * (L / 2 + .85) if a else 0, 1.5) if a else (sd * (W / 2 + .85), 0, 1.5), (W + 2.2, .5, .4) if a else (.5, L + 2.2, .4), (150, 147, 143), 'Slate', r=.08) for a in (0, 1) for sd in (-1, 1)]
    logc = lambda: mix((120, 80, 52), (152, 106, 70), r.random())
    for i, z in enumerate(np.arange(2.3, H + 1.3, 1.36)):
        for sd in (-1, 1): e = r.uniform(.9, 1.5, 4); s.tube((sd * W / 2, -L / 2 - e[0], z), (sd * W / 2, L / 2 + e[1], z), .76, .74, logc(), 'Wood', 14, bevel=.2); s.tube((-W / 2 - e[2], sd * L / 2, z + .1), (W / 2 + e[3], sd * L / 2, z + .1), .76, .74, logc(), 'Wood', 14, bevel=.2)
    rise = W * .40; top = H + 1.4; o = 5; ew = W / 2 + o; ly = L / 2 + 5.5; slope = rise / (W / 2); ang = math.atan(slope); ln = ew / math.cos(ang)
    for sd in (-1, 1):
        n = int(W / 1.3); xs = np.linspace(-W / 2, W / 2, n + 1); [s.rbox(((a + b) / 2, sd * (L / 2 + .1), top + (rise * (1 - abs((a + b) / 2) / (W / 2))) / 2), (b - a - .06, .34, max(.4, rise * (1 - abs((a + b) / 2) / (W / 2)) + .3)), mix((98, 66, 46), (122, 86, 60), r.random()), 'WoodPlanks', r=.05) for a, b in zip(xs, xs[1:])]
        s.add([(-W / 2, sd * L / 2, top - .4), (W / 2, sd * L / 2, top - .4), (0, sd * L / 2, top + rise)], [(0, 1, 2)], (60, 42, 32), 'Wood', two=1); M = lambda sx: (rot('y', sx * ang), np.array([0, 0, top + rise])); [s.rbox((sx * ln / 2, sd * (ly - .2), .05), (ln + .3, .5, 1.1), dark, 'Wood', r=.08, M=M(sx)) for sx in (-1, 1)]; [s.rbox((sx * ln / 2, y, -.35), (ln - .6, .55, .7), dark, 'Wood', r=.07, M=M(sx)) for sx in (-1, 1) for y in ((sd * (L / 2 + 2.6)),)]; s.rbox((0, sd * (ly - .1), top + rise * .55), (W * .62, .5, .7), dark, 'Wood', r=.08).rbox((0, sd * (ly - .1), top + rise * .75), (.6, .5, rise * .5), dark, 'Wood', r=.08)
    rims = []
    for sx in (-1, 1):
        M = (rot('y', sx * ang), np.array([0, 0, top + rise])); s.rbox((sx * ln / 2, 0, .3), (ln, 2 * ly, .42), (66, 52, 44), 'WoodPlanks', r=.08, M=M); nx, ny = 30, 44; u = (1 - np.cos(np.linspace(0, math.pi, nx))) / 2; u = .45 * u + .55 * np.linspace(0, 1, nx); v = np.sin(np.linspace(-1, 1, ny) * math.pi / 2) * .4 + np.linspace(-1, 1, ny) * .6; U, V = np.meshgrid(u, v, indexing='ij'); g = fractal(nx, ny, 1.9, seed + 7 + sx); g2 = fractal(ny, 8, 1.4, seed + 20 + sx)[:, 0]; th = 2.1 + .3 * W / 44
        ex = np.clip((1 - U) * ln / 1.5, 0, 1); ey = np.clip((1 - np.abs(V)) * ly / 1.3, 0, 1); q = np.sqrt(1 - (1 - np.minimum(ex, 1)) ** 2) * np.sqrt(1 - (1 - ey) ** 2); X = U * (ln + .7 + .28 * g2[None]); Y = V * (ly + .5 + .15 * g); Z = .46 + th * q * (1 + .13 * g + .22 * U) - .5 * smoothstep(.985, 1, U) ; G = np.stack([sx * X, Y, Z], -1); s.grid(G, SNOW, 'Snow', M, flip=sx < 0, sharp=180); rims.append(G[0] @ M[0].T + M[1])
        for y in np.sort(r.uniform(-ly + 1, ly - 1, int(ly * 1.6))): h = r.uniform(.5, 2.3); p = M[0] @ np.array([sx * (ln + .3), y, .1]) + M[1]; s.lathe([(0, -h), (.035, -h * .7), (.10, -.2 * h), (.14, .15)], (214, 230, 244), 'Glass', 7, c=p, trans=.35, refl=.2, sharp=80)
    a, b = rims; q = np.linspace(0, 1, 7)[:, None, None]; mid = (a + b) / 2 + np.stack([0 * a[:, 0], 0 * a[:, 0], np.abs(a[:, 0] - b[:, 0]) / 2 * slope * .8], -1); s.grid(((1 - q) ** 2 * a + 2 * q * (1 - q) * mid + q * q * b), SNOW, 'Snow', flip=True, sharp=180)
    for sd in (-1, 1):
        for x in np.arange(-W / 2 + 6, W / 2 - 4, 8.2 if W > 30 else 7.4):
            if not (sd > 0 and abs(x + W * .3) < 4.5): window(s, (x, sd * (L / 2 + .72), H * .5 + 1.9), 3.6, 4.4, 'y', sd)
        for y in np.arange(-L / 2 + 6, L / 2 - 4, 8.4): window(s, (sd * (W / 2 + .72), y, H * .5 + 1.9), 3.6, 4.4, 'x', sd)
        window(s, (0, sd * (L / 2 + .30), top + rise * .32), 4.4 if W > 30 else 2.6, 3.8 if W > 30 else 2.4, 'y', sd)
    yd = L / 2 + 6; [s.rbox((x, yd, 1.0), (1.02, 10.4, .3), mix((128, 96, 70), (150, 116, 86), r.random()), 'WoodPlanks', r=.05) for x in np.arange(-W / 2 - 2.5, W / 2 + 3, 1.08)]; s.rbox((0, yd, .1), (W + 5.6, 9.8, 1.4), dark, 'Wood', r=.1)
    for x in np.arange(-W / 2 - 2, W / 2 + 3, 4.5):
        if abs(x + W * .3) > 2.6: s.rbox((x, L / 2 + 10.7, 2.7), (.55, .55, 3.4), dark, 'Wood', r=.07); snow_cap(s, x, L / 2 + 10.7, 4.38, .85, .85, .42, int(x * 7) % 40)
    for a, b in ((-W / 2 - 2, -W * .3 - 2.6), (-W * .3 + 2.6, W / 2 + 2.5)): [s.tube((a, L / 2 + 10.7, z), (b, L / 2 + 10.7, z), rr, rr, (112, 78, 54), 'Wood', 10) for z, rr in ((3.9, .24), (2.9, .16), (2.0, .16))]; snow_cap(s, (a + b) / 2, L / 2 + 10.7, 4.08, b - a, .42, .3, 6, 24)
    [s.rbox((-W * .3, L / 2 + 11.4 + i * 1.1, .55 - i * .62), (5, 1.3, .34), (138, 104, 76), 'WoodPlanks', r=.06) for i in range(4)]; dx = -W * .3; s.rbox((dx, L / 2 + .75, 4.9), (4.6, .3, 7.4), (86, 52, 36), 'WoodPlanks', r=.05).rbox((dx, L / 2 + .95, 6.6), (2.6, .16, 2.4), (255, 188, 104), 'Neon', r=.04); [s.rbox((dx + x, L / 2 + .95, 4.9), (.5, .55, 7.8), dark, 'Wood') for x in (-2.5, 2.5)]; s.rbox((dx, L / 2 + .95, 8.8), (5.6, .6, .5), dark, 'Wood'); s.rbox((dx, L / 2 + .98, 6.6), (.14, .22, 2.4), dark, 'Wood').ball((dx + 1.7, L / 2 + 1.05, 4.7), .17, (196, 160, 80), 'Metal', 2)
    for sx in (-1, 1): p = np.array([dx + sx * 3.4, L / 2 + 1.5, 7.2]); s.rbox(p, (.6, .6, .95), (255, 206, 128), 'Neon', r=.1).lathe([(.55, .5), (.5, .58), (.1, .85), (0, .87)], BLACK, 'Metal', 12, c=p).rbox(p - [0, .5, -.3], (.12, .8, .12), BLACK, 'Metal')
    cx, cy = W * .28, -L * .2; s.rbox((cx, cy, top + rise * .75), (4, 4, rise * 1.35 + 6), st, 'Cobblestone', r=.25).rbox((cx, cy, top + rise * 1.42 + 3.2), (4.8, 4.8, .6), (110, 107, 104), 'Slate', r=.1); [s.lathe([(.55, 0), (.5, 1.1), (.62, 1.15), (.62, 1.3), (0, 1.31)], (120, 74, 56), 'Slate', 16, c=(cx + q, cy, top + rise * 1.42 + 3.5)) for q in (-.9, .9)]; snow_cap(s, cx, cy, top + rise * 1.42 + 3.48, 4.7, 4.7, .8, 17)
    for i in range(46): s.tube((W / 2 + 1.0 + (i % 9) * .1 * 0, -L / 2 + 2 + (i % 12) * .62, 2.0 + (i // 12) * .6), (W / 2 + 3.4 + r.uniform(-.1, .15), -L / 2 + 2 + (i % 12) * .62, 2.0 + (i // 12) * .6), .29, .29, mix((150, 112, 78), (186, 148, 106), r.random()), 'Wood', 9)
    s.rbox((W / 2 + 2.2, -L / 2 + 5.4, .9), (3.2, 8.4, 1.4), dark, 'Wood', r=.1); snow_cap(s, W / 2 + 2.2, -L / 2 + 5.4, 4.25, 3.0, 8.0, .8, 23); snow_bank(s, W, L, seed); return s
def snow_bank(s, W, L, seed):
    """Drift lying against the foundation all round."""
    n = 120; a = np.linspace(0, TAU, n, endpoint=False); q = 1 / np.maximum(np.abs(np.cos(a)) / (W / 2 + 1), np.abs(np.sin(a)) / (L / 2 + 1)); g = fractal(8, n, 1.5, seed + 31)[0]; G = np.array([np.c_[np.cos(a) * (q + d), np.sin(a) * (q + d), np.full(n, z) + g * .4 * (0 < d < 6)] for d, z in ((-1.2, 1.5), (.3, 1.35), (1.6, .8), (3.2, .1), (5.2, -.9), (7, -2.2))]); s.grid(G, SNOW, 'Snow', wrap=True, flip=True, sharp=180)
@group
def buildings(): lodge('Lodge', 44, 32, 13, 4); lodge('Cabin', 20, 18, 8, 9)

# ================================================================ machines
@group
def vehicles():
    s = B('SnowGun', ao=2.5); y = (222, 158, 34); s.lathe([(.9, -2), (.8, .1), (.3, .3), (.26, 4.0), (.34, 4.2), (.34, 4.6), (0, 4.65)], (88, 94, 104), 'Metal', 20); [s.tube((0, 0, .9), (1.9 * math.cos(q), 1.9 * math.sin(q), -.5), .12, .12, (88, 94, 104), 'Metal', 10) for q in (.5, 2.6, 4.7)]; M0 = rot('x', .42) @ rot('x', -math.pi / 2); c = np.array([0, 0, 6.2]); M = (M0, c)
    s.lathe([(1.36, -2.2), (1.62, -2.1), (1.72, -1.7), (1.72, .8), (1.60, 1.7), (1.50, 1.85), (1.40, 1.86), (1.42, 1.6), (1.46, 0), (1.36, -2.2)], y, 'SmoothPlastic', 36, M=M, refl=.06).lathe([(1.52, 1.72), (1.66, 1.75), (1.66, 2.0), (1.52, 2.02)], STEEL, 'Metal', 36, M=M); [s.tube((1.59 * math.cos(q), 1.59 * math.sin(q), 1.98), (1.56 * math.cos(q), 1.56 * math.sin(q), 2.16), .05, .035, (190, 160, 90), 'Metal', 8, M=M) for q in np.arange(24) / 24 * TAU]; s.lathe([(0, -1.4), (.55, -1.35), (.55, 1.2), (.35, 1.7), (0, 1.8)], (54, 58, 66), 'Metal', 20, M=M)
    for q in np.arange(7) / 7 * TAU: u, v = np.meshgrid(np.linspace(.5, 1.38, 6), np.linspace(-1, 1, 5)); tw = .75 - .3 * u; s.grid(np.stack([u, v * .28 * np.cos(tw), -1.0 + v * .28 * np.sin(tw)], -1), (150, 156, 164), 'Metal', (M0 @ rot('z', q), c), two=1, sharp=80)
    [s.lathe([(r_, -2.22), (r_ + .03, -2.2), (r_, -2.18)], BLACK, 'Metal', 28, M=M) for r_ in (.4, .75, 1.1, 1.4)]; [s.rbox((0, 0, -2.2), (2.8, .05, .04), BLACK, 'Metal', M=(M0 @ rot('z', q), c)) for q in (0, math.pi / 2)]; [s.rbox((sd * 1.9, 0, 5.6), (.16, .8, 2.2), (88, 94, 104), 'Metal', r=.06) for sd in (-1, 1)]; s.rbox((0, 0, 4.7), (3.9, .8, .3), (88, 94, 104), 'Metal'); s.rbox((1.0, -1.2, 2.2), (1.3, .7, 1.7), y, 'SmoothPlastic', r=.1); s.pipe([(.2, -1.2, 1.3), (-.8, -2.2, -.1), (-2.6, -2.8, -.4), (-5, -2.2, -.5)], .17, (42, 60, 110), 'Rubber', n=10, smooth=5); snow_cap(s, 1.0, -1.2, 3.03, 1.3, .7, .3, 3)
    s = B('Snowcat', ao=4); red = (178, 30, 30); bk = (38, 40, 46)
    for sd in (-1, 1):
        x = sd * 4.6; tr = [(6.0, .55), (6.9, .9), (7.4, 1.7), (6.9, 2.75), (5.8, 3.1), (0, 3.15), (-5.8, 3.1), (-6.9, 2.75), (-7.4, 1.7), (-6.9, .9), (-6.0, .3), (0, .22)]; from scipy.interpolate import CubicSpline; q = np.arange(13); cs = CubicSpline(q, np.array(tr + tr[:1]), bc_type='periodic'); pt = cs(np.linspace(0, 12, 97)[:-1]); nn = np.gradient(pt, axis=0); nn = unit(np.c_[nn[:, 1], -nn[:, 0]]); nn *= np.sign((nn * pt).sum(1).mean() - (nn * [0, 1.7]).sum(1).mean() + 1e-6)
        ring = lambda off, xx: np.c_[np.full(96, x + xx), pt[:, 0] + nn[:, 0] * off, pt[:, 1] + nn[:, 1] * off]; s.grid(np.stack([ring(0, -1.45), ring(.14, -1.45), ring(.14, 1.45), ring(0, 1.45), ring(-.12, 1.45), ring(-.12, -1.45), ring(0, -1.45)], 1).transpose(1, 0, 2), bk, 'Rubber', wrap=True, sharp=50, flip=True)
        for i in range(0, 96, 3): f, u = np.array([0, *nn[i]]), np.array([0, nn[i][1], -nn[i][0]]); s.rbox((0, 0, 0), (3.0, .16, .34), (150, 154, 160), 'Metal', r=.04, M=(np.c_[[1, 0, 0], u, f], np.array([x, pt[i, 0] + nn[i, 0] * .26, pt[i, 1] + nn[i, 1] * .26])))
        for y_, z, rr in ((6.2, 1.75, 1.05), (-6.2, 1.75, 1.05), (3.6, 1.25, .92), (1.2, 1.25, .92), (-1.2, 1.25, .92), (-3.6, 1.25, .92)): s.lathe([(0, -1.0), (rr * .4, -1.0), (rr * .45, -.8), (rr * .8, -.8), (rr, -.9), (rr, .9), (rr * .8, .8), (rr * .45, .8), (rr * .4, 1.0), (0, 1.0)], (64, 67, 75), 'Rubber', 24, M=(rot('y', math.pi / 2), np.array([x, y_, z])))
        s.rbox((x, -.4, 3.75), (3.1, 12.4, .22), red, 'SmoothPlastic', r=.09, refl=.1)
    s.rbox((0, -.3, 3.1), (6.6, 13, 2.2), bk, 'Metal', r=.25); s.rbox((0, -4.2, 5.1), (7.2, 5.6, 2.6), red, 'SmoothPlastic', r=.5, n=2, taper=.95, refl=.1); [s.rbox((0, -6.9 - .02, 4.5 + i * .4), (5, .2, .2), bk, 'Metal') for i in range(5)]; s.rbox((0, 4.6, 4.7), (6.6, 3.0, 1.8), red, 'SmoothPlastic', r=.5, n=2, taper=.92, refl=.1)
    cab = loft([(4.0, 3.4, 3.1, 0, 1.6, 4.5), (5.6, 3.5, 3.3, 0, 1.7, 4.6), (7.4, 3.35, 3.0, 0, 1.55, 4.6), (8.9, 3.05, 2.5, 0, 1.25, 4.4), (9.5, 2.7, 2.15, 0, 1.15, 4.0)], 23, 48)[0]; k0, k1 = 7, 20; s.grid(cab[:k0 + 1:7], red, 'SmoothPlastic', wrap=True, sharp=70, refl=.1); s.grid((cab * [.985, 1, 1])[k0:k1 + 1], (40, 54, 66), 'Glass', wrap=True, sharp=80, refl=.4, trans=.2); s.grid(np.concatenate([cab[k1:], cab[-1:].mean(1, keepdims=True).repeat(48, 1) + [0, 0, .1]]), red, 'SmoothPlastic', wrap=True, sharp=70, refl=.1); [s.pipe(cab[k0:k1 + 1:3, j] * [1.0, 1, 1], .13, bk, 'Metal', n=8) for j in (5, 19, 24, 29, 43, 0)]; snow_cap(s, 0, 1.15, 9.55, 4.4, 3.4, .35, 5)
    [s.rbox((x_, 2.9, 9.75), (.8, .45, .5), bk, 'Metal', r=.08) for x_ in (-2, -.7, .7, 2)]; [s.lathe([(0, 0), (.21, 0), (.2, .05), (0, .07)], (255, 240, 205), 'Neon', 14, M=(rot('x', -math.pi / 2), np.array([x_, 3.12, 9.75]))) for x_ in (-2, -.7, .7, 2)]; s.lathe([(.22, 0), (.26, .1), (.24, .5), (.1, .62), (0, .63)], (255, 150, 30), 'Neon', 14, c=(0, -.4, 9.9))
    u, v = np.meshgrid(np.linspace(-1, 1, 25), np.linspace(-1, 1, 11)); bl = np.stack([8.2 * u, 9.3 + 1.1 * np.abs(u) ** 6 * 1.6 - .75 * (1 - v ** 2) + .12 * v, 2.4 + 2.2 * v], -1); s.grid(bl, (206, 150, 36), 'Metal', sharp=70); s.grid(bl - [0, .18, 0], (170, 122, 30), 'Metal', sharp=70, flip=True); s.pipe(bl[-1] - [0, .09, 0], .15, (206, 150, 36), 'Metal', n=8); s.pipe(bl[0] - [0, .09, 0], .16, STEEL, 'Metal', n=8); [s.tube((x_, 5.6, 2.4), (x_ * 1.2, 8.32, 2.2), .28, .28, (78, 84, 94), 'Metal', 12) for x_ in (-2.6, 2.6)]; [s.tube((x_, 6.0, 4.2), (x_, 8.36, 3.6), .15, .15, STEEL, 'Metal', 12) for x_ in (-1.4, 1.4)]
    s.tube((-8, -9.6, 1.1), (8, -9.6, 1.1), .62, .62, (58, 62, 72), 'Metal', 20); [s.rbox((x_, -9.6 + .7 * math.cos(q), 1.1 + .7 * math.sin(q)), (.12, .24, .24), STEEL, 'Metal') for i, x_ in enumerate(np.linspace(-7.6, 7.6, 44)) for q in (i * 1.1, i * 1.1 + 3.14)]; G = np.array([[(x_, -9.7 - 1.2 * math.cos(q), 1.2 + 1.15 * math.sin(q)) for x_ in np.linspace(-8.2, 8.2, 9)] for q in np.linspace(-.35, 2.3, 9)]); s.grid(G, red, 'SmoothPlastic', two=1, refl=.1, sharp=70); [s.tube((x_, -6.4, 2.6), (x_, -9.2, 1.9), .2, .2, (78, 84, 94), 'Metal', 12) for x_ in (-2, 2)]
    s = B('Snowman', ao=3, seed=3); [s.ball((0, 0, z), q, SNOW, 'Snow', 4, rough=.035, freq=2.2, sq=(1, 1, .95)) for z, q in ((1.6, 2), (4.25, 1.45), (6.3, 1.05))]; s.lathe([(.19, 0), (.15, .3), (.17, .5), (.07, 1.1), (0, 1.4)], (226, 110, 30), 'SmoothPlastic', 14, M=(rot('x', -math.pi / 2), np.array([0, .95, 6.3]))); s.lathe([(1.55, 7.0), (1.58, 7.05), (1.5, 7.14), (.95, 7.16), (.9, 7.3), (.94, 8.5), (.88, 8.62), (0, 8.64)], (32, 33, 38), 'Fabric', 32).lathe([(.96, 7.2), (.99, 7.25), (.97, 7.55), (.93, 7.6)], (160, 36, 36), 'Fabric', 32); snow_cap(s, 0, 0, 8.6, 1.6, 1.6, .3, 2)
    s.pipe([(1.12 * math.cos(q), 1.12 * math.sin(q), 5.42 + .05 * math.sin(3 * q)) for q in np.arange(20) / 20 * TAU], .24, (170, 38, 38), 'Fabric', n=10, closed=True); s.pipe([(.35, 1.2, 5.4), (.5, 1.55, 4.9), (.45, 1.62, 4.2), (.5, 1.6, 3.7)], [.2, .23, .23, .2], (170, 38, 38), 'Fabric', n=10, smooth=4); [s.ball((x, .93, 6.62), .15, (30, 30, 34), 'Slate', 2, rough=.1) for x in (-.36, .36)]; [s.ball((.1 * math.sin(i * 9), 1.38 + .05 * (i == 1), 3.7 + i * .55), .14, (30, 30, 34), 'Slate', 2, rough=.1) for i in range(3)]; [s.ball((.1 * i, math.sqrt(1.07 - .01 * i * i - (.38 - .02 * i * i) ** 2), 5.92 + .02 * i * i), .07, (30, 30, 34), 'Slate', 1) for i in range(-4, 5)]
    for sd in (-1, 1): s.pipe([(sd * 1.2, 0, 4.6), (sd * 2.2, .1, 5.2), (sd * 2.8, .2, 5.3), (sd * 3.5, .3, 6.0)], [.12, .10, .08, .04], (92, 66, 48), 'Wood', n=8, smooth=3); [s.pipe([(sd * 2.8, .2, 5.3), (sd * (2.8 + dx), .3, 5.3 + dz)], [.07, .03], (92, 66, 48), 'Wood', n=6) for dx, dz in ((.75, .1), (.2, .75))]

# ================================================================ things to collect
@group
def pickups():
    s = B('Flake', ao=0); g = (255, 196, 72)
    for i in range(6):
        M = (rot('y', i / 6 * TAU), np.zeros(3)); s.lathe([(.11, 0), (.13, 1.2), (.09, 2.3), (.05, 2.62), (0, 2.75)], g, 'Metal', 10, M=M, refl=.35)
        for z, l in ((.95, .55), (1.45, .85), (1.95, .6)): [s.lathe([(.075, 0), (.06, l * .7), (0, l)], g, 'Metal', 8, M=(M[0] @ rot('y', sd * math.pi / 3), M[0] @ np.array([0, 0, z])), refl=.35) for sd in (-1, 1)]
    s.ball((0, 0, 0), .36, (255, 226, 150), 'Neon', 3); s.add(*(lambda V, F: (V * [.62, .2, .62], F))(*ico(1)), g, 'Metal', sharp=10, refl=.35)
    s = B('Coin', ao=.4, floor=.7); s.lathe([(0, -.10), (.98, -.10), (1.02, -.15), (1.16, -.16), (1.24, -.09), (1.25, 0), (1.24, .09), (1.16, .16), (1.02, .15), (.98, .10), (0, .10)], (232, 178, 60), 'Metal', 56, M=(rot('x', math.pi / 2), np.zeros(3)), refl=.3)
    for fy in (-1, 1): s.add([(-.62, fy * .10, -.42), (.62, fy * .10, -.42), (.10, fy * .10, .55), (-.28, fy * .10, .08), (0, fy * .18, -.1), (.24, fy * .10, .22)], [(0, 1, 4), (1, 5, 4), (5, 2, 4), (2, 3, 4), (3, 0, 4)] if fy < 0 else [(1, 0, 4), (5, 1, 4), (2, 5, 4), (3, 2, 4), (0, 3, 4)], (255, 226, 140), 'Metal', sharp=10, refl=.3)
    [s.rbox((1.2 * math.cos(q), 0, 1.2 * math.sin(q)), (.06, .24, .06), (206, 150, 44), 'Metal', r=.015, M=None) for q in np.arange(36) / 36 * TAU]

# ================================================================ shading, ambient occlusion, export
def corner_normals(V, T, G, NN, SH):
    """Per-corner normals: smooth across edges flatter than the piece's angle, big faces weigh more; given normals win."""
    fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]); area = np.linalg.norm(fn, axis=1); fu = fn / (area[:, None] + 1e-15); out = np.repeat(fu[:, None], 3, 1)
    _, wid = np.unique(np.c_[np.round(V[T.ravel()] * 2000).astype(np.int64), np.repeat(G, 3)], axis=0, return_inverse=True); wid = wid.ravel(); n = len(wid); need = np.isnan(NN[:, 0, 0]); cs = np.cos(np.radians(SH))
    A = sparse.coo_matrix((np.ones(n), (np.arange(n), wid))).tocsr(); fi = np.repeat(np.arange(len(T)), 3); pr = (A @ A.T).tocoo(); a, b = pr.row, pr.col; k = need[fi[a]] & ((fu[fi[a]] * fu[fi[b]]).sum(1) > cs[fi[a]] - 1e-6); a, b = a[k], b[k]
    P = V[T]; e1, e2 = unit(np.roll(P, -1, 1) - P), unit(np.roll(P, 1, 1) - P); ang = np.arccos(np.clip((e1 * e2).sum(-1), -1, 1)).ravel(); w = (area[fi] * ang)[b]; acc = np.zeros((n, 3))
    for c in range(3): acc[:, c] = np.bincount(a, w * fu[fi[b], c], n)
    out = np.where(need[:, None, None], unit(acc).reshape(-1, 3, 3), np.nan_to_num(NN)); return unit(np.where(np.isfinite(out), out, np.repeat(fu[:, None], 3, 1)))
def bake_ao(V, T, dist, samples=32):
    bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = samples; sc.render.threads_mode = 'FIXED'; sc.render.threads = 2; sc.world = bpy.data.worlds.new('W'); sc.world.light_settings.distance = dist
    me = bpy.data.meshes.new('m'); me.vertices.add(len(V)); me.vertices.foreach_set('co', V.astype(np.float32).ravel()); me.loops.add(T.size); me.loops.foreach_set('vertex_index', T.astype(np.int32).ravel()); me.polygons.add(len(T)); me.polygons.foreach_set('loop_start', np.arange(0, T.size, 3, dtype=np.int32)); me.update(calc_edges=True); me.polygons.foreach_set('use_smooth', np.ones(len(T), bool))
    me.materials.append(bpy.data.materials.new('x')); ca = me.color_attributes.new('AO', 'FLOAT_COLOR', 'POINT'); me.color_attributes.active_color = ca; ob = bpy.data.objects.new('m', me); sc.collection.objects.link(ob); bpy.context.view_layer.objects.active = ob; ob.select_set(True)
    bpy.ops.object.bake(type='AO', target='VERTEX_COLORS'); q = np.empty(len(V) * 4, np.float32); me.color_attributes['AO'].data.foreach_get('color', q); return np.clip(q[::4], 0, 1)
def bake(s):
    V = np.vstack(s.P); T = np.vstack(s.T); C, NN, UV, K, G, SH = [np.concatenate(x) for x in (s.C, s.NN, s.UV, s.K, s.G, s.SH)]; N = corner_normals(V, T, G, NN, SH); P = V[T]; keys = list(s.keys)
    if s.ao:
        u, inv = np.unique(np.c_[np.round(P.reshape(-1, 3) * 2000), np.round(N.reshape(-1, 3) * 12)].astype(np.int64), axis=0, return_inverse=True); inv = inv.ravel(); W = np.zeros((len(u), 3)); W[inv] = P.reshape(-1, 3); clean = np.array([not (k[2] or k[3]) for k in keys])[K]
        ao = bake_ao(W, inv.reshape(-1, 3)[clean], s.ao)[inv].reshape(-1, 3) if clean.any() else np.ones((len(T), 3)); emit = np.array([k[0] == 'Neon' or k[2] == 1 for k in keys])[K]; ao = np.where(emit[:, None], 1, s.floor + (1 - s.floor) * ao ** .8); C = C * ao[..., None]
    ax = np.abs(np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])).argmax(1); box = np.stack([np.where((ax == 0)[:, None], P[..., 1], P[..., 0]), -np.where((ax == 2)[:, None], P[..., 1], P[..., 2])], -1) / TILE; UV = np.where(np.isnan(UV), box, UV); parts = []
    P = np.stack([P[..., 0], P[..., 2], -P[..., 1]], -1); N = np.stack([N[..., 0], N[..., 2], -N[..., 1]], -1); C = np.clip(np.round(C), 0, 255)
    for k, key in enumerate(keys):
        m = K == k
        if not m.any(): continue
        if key[1] is None and key[2] == 0: UV[m] -= np.floor(UV[m].reshape(-1, 2).min(0))
        a = np.c_[P[m].reshape(-1, 3), N[m].reshape(-1, 3), UV[m].reshape(-1, 2), C[m].reshape(-1, 3)]; q = np.round(a * np.r_[[4000] * 3, [60] * 3, [4000] * 2, [.5] * 3]).astype(np.int64); _, i, inv = np.unique(q, axis=0, return_index=True, return_inverse=True); f = inv.reshape(-1, 3); f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]; f = f[np.sort(np.unique(np.sort(f, 1), axis=0, return_index=True)[1])]; parts.append(dict(key=key, v=a[i].astype(np.float32), f=f.astype(np.int32)))
    pickle.dump(parts, open(f'{CACHE}/{s.name}.pkl', 'wb')); print(f'{s.name:14s} {sum(len(p["f"]) for p in parts):6d} tris  {len(parts)} parts', flush=True)
ORDER = ['Rock_', 'Ski_', 'Board_', 'Pole', 'Helmet_', 'Goggles_', 'Rider_', 'Kicker_', 'Rail', 'StartGate', 'FinishGate', 'Gate', 'Piste', 'Trail', 'Net', 'Lift', 'Chair', 'Gondola', 'Lodge', 'Cabin', 'Snow']
def pack(export=True):
    head, blob, off, tex, trees = {}, [], 0, {}, {}; names = [os.path.basename(f)[:-4] for f in glob.glob(f'{CACHE}/*.pkl')]; names.sort(key=lambda n: ([i for i, o in enumerate(ORDER) if n.startswith(o)] or [99], len(n), n))
    for n in names:
        parts = trees[n] = pickle.load(open(f'{CACHE}/{n}.pkl', 'rb')); head[n] = []
        for p in parts:
            m, t, alpha, two, tint, refl, trans = p['key']
            for a in range(0, len(p['f']), 20000):
                f = p['f'][a:a + 20000]; u, inv = np.unique(f, return_inverse=True); v = p['v'][u]; assert len(u) < 60000, n; f = inv.reshape(-1, 3); lo, hi = v[:, :3].min(0), v[:, :3].max(0); sz = np.maximum(hi - lo, .001); u0 = v[:, 6:8].min(0); du = np.maximum(v[:, 6:8].max(0) - u0, 1e-5)
                b = np.round((v[:, :3] - lo) / sz * 65535).astype('<u2').tobytes() + np.round(v[:, 3:6] * 127).astype(np.int8).tobytes() + np.round((v[:, 6:8] - u0) / du * 65535).astype('<u2').tobytes() + v[:, 8:11].astype(np.uint8).tobytes() + f.astype('<u2').tobytes()
                head[n].append(dict(m=m, tex=t, alpha=alpha, two=two, tint=tint, refl=refl, trans=trans, nv=len(v), nt=len(f), o=off, lo=[round(float(x), 5) for x in lo], sz=[round(float(x), 5) for x in sz], uv=[round(float(x), 6) for x in (*u0, *du)])); blob.append(b); off += len(b)
    for f in glob.glob(f'{CACHE}/tex_*.npy'): tex[os.path.basename(f)[:-4]] = np.load(f)
    tmp = f'{D}/props_tmp{os.getpid()}.npz'; np.savez_compressed(tmp, head=json.dumps(dict(assets=head)), blob=np.frombuffer(b''.join(blob), np.uint8), **tex); os.replace(tmp, f'{D}/props.npz'); print(len(head), 'assets', off // 1024, 'KB', sum(p['nt'] for a in head.values() for p in a), 'triangles, textures', {k: v.shape for k, v in tex.items()})
    if export: blender_files(trees, tex)
def material(key, tex, cache={}):
    m, t, alpha, two, tint, refl, trans = key; name = m + (f'_{t}' if t else '') + ('_tint' if tint == 1 else '_accent' if tint == 2 else '') + (f'_r{int(refl * 100)}' if refl else '')
    if name in bpy.data.materials: return bpy.data.materials[name]
    mt = bpy.data.materials.new(name); mt.use_nodes = True; nt = mt.node_tree; b = nt.nodes['Principled BSDF']; vc = nt.nodes.new('ShaderNodeVertexColor'); vc.layer_name = 'Color'; out = vc.outputs[0]
    if t and f'tex_{t}' in tex:
        im = bpy.data.images.get(t)
        if not im: a = tex[f'tex_{t}']; h, w = a.shape[:2]; im = bpy.data.images.new(t, w, h, alpha=a.shape[2] == 4); p = np.ones((h, w, 4), np.float32); p[..., :a.shape[2]] = a[::-1] / 255.; im.pixels.foreach_set(p.ravel()); im.pack()
        x = nt.nodes.new('ShaderNodeTexImage'); x.image = im; mx = nt.nodes.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.blend_type = 'MULTIPLY'; mx.inputs[0].default_value = 1; nt.links.new(x.outputs[0], mx.inputs[6]); nt.links.new(vc.outputs[0], mx.inputs[7]); out = mx.outputs[2]
        if alpha: nt.links.new(x.outputs[1], b.inputs['Alpha'])
    nt.links.new(out, b.inputs['Base Color']); b.inputs['Roughness'].default_value = dict(Metal=.32, Glass=.06, Neon=.5, SmoothPlastic=.38, Rubber=.8, Leather=.55, Snow=.8).get(m, .8) * (1 - .7 * refl); b.inputs['Metallic'].default_value = .85 if m == 'Metal' else 0
    if m == 'Neon': nt.links.new(out, b.inputs['Emission Color']); b.inputs['Emission Strength'].default_value = 2
    if m == 'Fabric': b.inputs['Sheen Weight'].default_value = .25
    if m == 'Glass': b.inputs['Transmission Weight'].default_value = .5
    return mt
def to_object(n, p, tex, sc):
    v, f = p['v'], p['f']; me = bpy.data.meshes.new(n); me.vertices.add(len(v)); me.vertices.foreach_set('co', np.c_[v[:, 0], -v[:, 2], v[:, 1]].astype(np.float32).ravel()); me.loops.add(f.size); me.loops.foreach_set('vertex_index', f.ravel()); me.polygons.add(len(f)); me.polygons.foreach_set('loop_start', np.arange(0, f.size, 3, dtype=np.int32)); me.update(calc_edges=True); me.polygons.foreach_set('use_smooth', np.ones(len(f), bool))
    uv = me.uv_layers.new(name='UV'); q = v[f.ravel(), 6:8]; uv.data.foreach_set('uv', np.c_[q[:, 0], 1 - q[:, 1]].astype(np.float32).ravel()); c = me.color_attributes.new('Color', 'BYTE_COLOR', 'POINT'); c.data.foreach_set('color_srgb', np.c_[v[:, 8:11] / 255., np.ones(len(v))].astype(np.float32).ravel()); me.color_attributes.active_color = c; me.color_attributes.render_color_index = 0
    me.normals_split_custom_set_from_vertices(np.c_[v[:, 3], -v[:, 5], v[:, 4]].tolist()); me.materials.append(material(p['key'], tex)); ob = bpy.data.objects.new(n, me); sc.collection.objects.link(ob); return ob
def blender_files(trees, tex):
    bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; os.makedirs(OUT, exist_ok=True); x = 0; obs = []
    for n, parts in trees.items():
        lo = min(p['v'][:, 0].min() for p in parts); hi = max(p['v'][:, 0].max() for p in parts)
        for i, p in enumerate(parts): o = to_object(f'{n}__{p["key"][0]}' + (f'_{i}' if [q['key'][0] for q in parts[:i]].count(p['key'][0]) else ''), p, tex, sc); o.location.x = x - lo; obs.append(o)
        x += hi - lo + 3
    bpy.context.preferences.filepaths.save_version = 0; bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(f'{OUT}/props.blend'), compress=True)
    for o in obs: o.location.x = 0
    bpy.ops.object.select_all(action='SELECT'); bpy.ops.export_scene.gltf(filepath=os.path.abspath(f'{OUT}/SummitSend_Props.glb'), export_format='GLB', export_vertex_color='ACTIVE', export_yup=True)

if __name__ == '__main__':
    a = [x for x in sys.argv[1:] if not x.startswith('-')]
    for g in a or GROUPS:
        if g == 'pack': continue
        B.ALL.clear(); GROUPS[g]()
        for s in list(B.ALL.values()): bake(s)
    if '--no-pack' not in sys.argv: pack('--no-files' not in sys.argv)
