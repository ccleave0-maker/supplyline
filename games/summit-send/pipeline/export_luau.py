"""Turns the Blender builds into text the game can carry: src/data/packs/<id>/*.txt, src/data/assets/*.txt and shared/Generated/MountainIndex.luau.

Usage: export_luau.py            everything
       export_luau.py zermatt    one mountain pack       export_luau.py assets    props and trees only       export_luau.py index
Every stream is zstd + base64, cut into StringValues of under 190,000 characters: name_1, name_2 ...  Decoded by shared/Codec.luau.
"""
import base64, glob, json, os, re, shutil, sys, time
import numpy as np, zstandard
from concurrent.futures import ProcessPoolExecutor
from scipy.ndimage import binary_dilation, binary_erosion
from geo import D
from mountains import MOUNTAINS, SIZE, CELL, N
import codec
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src'); HALF = SIZE / 2; CHUNK = 188000
Z = zstandard.ZstdCompressor(level=19)
MIX = dict(niseko=dict(Birch=.52, Ghost=.26, SpruceBaby=.1, SpruceA=.12), whistler=dict(SpruceDark=.5, SpruceC=.18, Ghost=.18, SpruceBaby=.08, SpruceB=.06),
           deervalley=dict(Aspen=.42, SpruceA=.24, SpruceC=.2, SpruceBaby=.08, SpruceB=.06), jackson=dict(SpruceC=.34, SpruceA=.26, Aspen=.18, SpruceDark=.14, SpruceBaby=.08))
ALPS = dict(SpruceA=.3, SpruceB=.22, SpruceDark=.16, Larch=.22, SpruceBaby=.1)

def write(folder, name, raw, packed=False):
    s = base64.b64encode(raw if packed else Z.compress(raw)).decode(); n = 0
    for i in range(0, len(s), CHUNK): n += 1; open(f'{folder}/{name}_{n}.txt', 'w').write(s[i:i + CHUNK])
    return n
def zz(a): a = (np.asarray(a).astype(np.int64) + 32768) % 65536 - 32768; return np.where(a >= 0, 2 * a, -2 * a - 1).astype(np.uint16)
def planes16(a): a = np.asarray(a).astype(np.uint16); return (a & 255).astype(np.uint8).tobytes() + (a >> 8).astype(np.uint8).tobytes()
def d16(a): a = np.asarray(a).astype(np.int64); return planes16(zz(np.diff(np.r_[0, a])))
def d8(a): return (np.diff(np.r_[0, np.asarray(a).astype(np.int64)]) % 256).astype(np.uint8).tobytes()

# ---------------------------------------------------------------- one mesh -> bytes
def morton(p):
    q = ((p - p.min(0)) / (np.ptp(p, axis=0) + 1e-6) * 1023).astype(np.int64); k = np.zeros(len(p), np.int64)
    for b in range(10):
        for a in range(3): k |= ((q[:, a] >> b) & 1) << (3 * b + a)
    return k
def pack_mesh(P, NR, F, uv=None, col=None, sort=True):
    """Positions become 16-bit steps inside the bounding box; the game builds the mesh around its box centre."""
    F = F[np.linalg.norm(np.cross(P[F[:, 1]] - P[F[:, 0]], P[F[:, 2]] - P[F[:, 0]]), axis=1) > 1e-9]; F = F[np.sort(np.unique(np.sort(F, 1), axis=0, return_index=True)[1])]      # no slivers, no face twice
    if sort: F = F[np.argsort(morton(P[F].mean(1)), kind='stable')]
    u, first = np.unique(F.ravel(), return_index=True); order = u[np.argsort(first)]; mp = np.full(len(P), -1); mp[order] = np.arange(len(order)); F = mp[F]; P, NR = P[order], NR[order]
    lo, hi = P.min(0), P.max(0); sz = np.maximum(hi - lo, .02); q = np.round((P - lo) / sz * 65535).astype(np.int64); nr = np.clip(np.round(NR / (np.linalg.norm(NR, axis=1)[:, None] + 1e-9) * 127), -127, 127).astype(np.int64)
    b = b''.join(d16(q[:, k]) for k in range(3)) + b''.join(d8(nr[:, k]) for k in range(3)); h = dict(nv=len(P), nt=len(F), lo=np.round(lo, 4).tolist(), sz=np.round(sz, 4).tolist())
    if uv is not None:
        uv = uv[order]; u0 = uv.min(0); du = np.maximum(np.ptp(uv, axis=0), 1e-6); b += b''.join(d16(np.round((uv[:, k] - u0[k]) / du[k] * 65535)) for k in range(2)); h['uv'] = [round(float(x), 6) for x in (*u0, *du)]
    if col is not None: col = col[order]; b += b''.join(d8(col[:, k]) for k in range(3)); h['col'] = 1
    F = np.stack([F, np.roll(F, -1, 1), np.roll(F, -2, 1)], 1)[np.arange(len(F)), F.argmin(1)]; b += d16(F[:, 0]) + planes16(zz(F[:, 1] - F[:, 0])) + planes16(zz(F[:, 2] - F[:, 0]))
    return h, b
def bisect(P, NR, F, limit=1000.0):
    """Cut every edge longer than `limit` in half (flat valleys and sea come out of Blender as huge triangles). Shared edges share the new point, so no cracks."""
    V, Q, T, mid = P.astype(float).tolist(), NR.astype(float).tolist(), [], {}; todo = [tuple(int(i) for i in f) for f in F]
    while todo:
        f = todo.pop(); e = [sum((V[f[k]][c] - V[f[(k + 1) % 3]][c]) ** 2 for c in range(3)) for k in range(3)]; k = e.index(max(e))
        if e[k] <= limit * limit: T.append(f); continue
        a, b, c = f[k], f[(k + 1) % 3], f[(k + 2) % 3]; key = (min(a, b), max(a, b))
        if key not in mid: mid[key] = len(V); V.append([(x + y) / 2 for x, y in zip(V[a], V[b])]); Q.append([(x + y) / 2 for x, y in zip(Q[a], Q[b])])
        m = mid[key]; todo += [(a, m, c), (m, b, c)]
    return np.array(V, np.float32), np.array(Q, np.float32), np.array(T, np.int64)
def split(P, F, idx, out, size=2000, tris=20000):
    p = P[F[idx]].reshape(-1, 3); ext = np.ptp(p, axis=0)
    if (ext <= size).all() and len(idx) <= tris: out.append(idx); return
    big = (ext > size).any(); a = int(np.argmax(ext if big else ext * [1, 0, 1])); c = P[F[idx]].mean(1)[:, a]; k = max(2, int(np.ceil(ext[a] / (size - 350)))) if big else 2; e = np.linspace(c.min(), c.max() + 1e-3, k + 1)
    for i in range(k):
        s = idx[(c >= e[i]) & (c < e[i + 1])]
        if len(s): split(P, F, s, out, size, tris)

# ---------------------------------------------------------------- one mountain
def spline(H, x, z):
    """Uniform cubic B-spline, the same surface shared/Field.luau rides on."""
    gx, gz = (np.asarray(x) + HALF) / CELL, (np.asarray(z) + HALF) / CELL; i, j = np.floor(gx).astype(int), np.floor(gz).astype(int); fx, fz = gx - i, gz - j; w = lambda t: np.stack([(1 - t) ** 3, 3 * t ** 3 - 6 * t ** 2 + 4, -3 * t ** 3 + 3 * t ** 2 + 3 * t + 1, t ** 3]) / 6
    a, b = w(fx), w(fz); return sum(b[r] * a[c] * H[np.clip(j + r - 1, 0, N - 1), np.clip(i + c - 1, 0, N - 1)] for r in range(4) for c in range(4))
def pack(mid):
    t0 = time.time(); d = np.load(f'{D}/built_{mid}.npz'); m = json.loads(str(d['meta'])); H, mat, corr = d['H'], d['mat'], d['corr'].astype(bool); out = f'{ROOT}/data/packs/{mid}'; shutil.rmtree(out, ignore_errors=True); os.makedirs(out); n = 0; rng = np.random.default_rng(3)
    # ground: heights in 1/16 stud (whole studs outside the play corridor, where the photo scenery covers them), each cell predicted from its neighbours
    fine = binary_dilation(corr, iterations=3); q = np.clip(np.round(H * 16), 0, 65535).astype(np.int64); q = np.where(fine, q, np.round(q / 16).astype(np.int64) * 16); up = np.pad(q, ((1, 0), (1, 0)))
    pred = up[1:, :-1] + up[:-1, 1:] - up[:-1, :-1]; n += write(out, 'ground', planes16(zz(q - pred)) + mat.tobytes() + corr.astype(np.uint8).tobytes()); h = (q / 16).astype(np.float32)
    # trees and rocks, 10 bytes each, shuffled so any first part of the list is an even thinning
    names = json.loads(str(np.load(f'{D}/trees.npz')['head']))['species']; mix = MIX.get(mid, ALPS)
    def place(T, trees):
        T = T[rng.permutation(len(T))].astype(np.float64)
        if not len(T): return b''
        if not trees: sp = np.minimum((T[:, 5] * 3).astype(int), 2)
        else:
            sp = np.array([names.index(k) for k in rng.choice(list(mix), len(T), p=np.array(list(mix.values())) / sum(mix.values()))]); top = T[:, 1] > m['treeline'] - 90
            sp = np.where(top & (rng.random(len(T)) < .6), names.index('Ghost') if 'Ghost' in mix else names.index('SpruceBaby'), sp)
        c = [np.round((T[:, 0] + HALF) * 12.8), np.round(T[:, 1] * 16), np.round((T[:, 2] + HALF) * 12.8)]; e = [np.clip(np.round(T[:, 3] * 64), 1, 255), T[:, 4] % 256, T[:, 5] * 255.9, sp]
        return b''.join(planes16(np.clip(a, 0, 65535)) for a in c) + b''.join(np.asarray(a).astype(np.uint8).tobytes() for a in e)
    n += write(out, 'place', place(d['trees'], True) + place(d['rocks'], False))
    # scenery meshes: texture 0 = ground photo, 1-4 = the photo of each side of the horizon (E, S, W, N)
    parts, blob, off = [], [], 0; P, NR, F = bisect(d['iv'], d['in_'], d['if_']); jobs = [(0, P, F, NR)]; P, NR, F = bisect(d['ov'], d['on'], d['of']); c = P[F].mean(1); side = np.where(np.abs(c[:, 0]) >= np.abs(c[:, 2]), np.where(c[:, 0] > 0, 1, 3), np.where(c[:, 2] > 0, 2, 4)); jobs += [(s, P, F[side == s], NR) for s in (1, 2, 3, 4)]
    for tex, P, F, NR in jobs:
        g = np.cross(P[F[:, 1]] - P[F[:, 0]], P[F[:, 2]] - P[F[:, 0]]); F = np.where((g[:, 1] < 0)[:, None], F[:, ::-1], F); lst = []; split(P, F, np.arange(len(F)), lst)      # up-facing, counter-clockwise from above
        for idx in lst: h_, b = pack_mesh(P, NR, F[idx]); parts.append(dict(tex=tex, o=off, **h_)); blob.append(b); off += len(b)
    n += write(out, 'mesh', b''.join(blob)); assert max(max(p['sz']) for p in parts) < 2048 and max(p['nt'] for p in parts) <= 20000
    z = [codec.encode(d['itex'], 1.4)] + [codec.encode(t, 1.7) for t in d['otex']]; n += sum(write(out, f'photo{i}', b, True) for i, b in enumerate(z))
    # colours of the voxel ground: what the photo shows along the rim, where terrain and scenery meet
    px = np.clip(((np.arange(1024) + .5) * SIZE / 1024 / CELL).astype(int), 0, N - 1); rim = binary_dilation(corr, iterations=12) & ~binary_erosion(corr, iterations=12, border_value=1); M, R = mat[px][:, px], rim[px][:, px]; it = d['itex'].reshape(-1, 3).astype(float); lum = it.mean(1); s = (R & (M < 2)).ravel(); r = (M == 2).ravel()
    snow = np.mean(it[s & (lum > np.percentile(lum[s], 60))], 0); snow = np.minimum(snow * max(1, 214 / snow.mean()), 250)
    rock = np.median(it[r & (lum < np.percentile(lum[r], 12))], 0) if r.sum() > 400 else np.array([112, 108, 106.]); rock = rock * np.clip(rock.mean(), 78, 122) / rock.mean()      # most mapped rock is half snow in the photo
    meta = dict(id=mid, name=m['name'], place=m['place'], lat=m['lat'], lon=m['lon'], emin=round(m['emin'], 1), treeline=round(m['treeline'], 1), top=round(m['top'], 1), sun=m['sun'], lifts=m['lifts'], files=n + 1, trees=len(d['trees']), rocks=len(d['rocks']), meshes=parts, snow=snow.round().astype(int).tolist(), rock=rock.round().astype(int).tolist(),
        trails=[dict(name=t['name'], diff=t['diff'], width=t['width'], realLength=t['real_len'], realDrop=t['real_drop'], points=[round(float(v), 1) for p in t['pts'] for v in p], jumps=t['jumps']) for t in m['trails']])
    s = json.dumps(meta, ensure_ascii=False, separators=(',', ':')); assert len(s) < 190000; open(f'{out}/meta.txt', 'w').write(s)
    # numbers for tests/world.luau
    rr = np.random.default_rng(1); w = np.argwhere(corr[3:-3, 3:-3]) + 3; w = w[rr.choice(len(w), 40)]; x = -HALF + CELL * w[:, 1] + rr.uniform(-4, 4, 40); zc = -HALF + CELL * w[:, 0] + rr.uniform(-4, 4, 40); rgb = codec.decode(z[0])[0]; o2 = codec.decode(z[2])[0]; pp = rr.integers(0, 1024, (30, 2))
    json.dump(dict(cells=[[int(a), int(b), float(h[a, b]), int(mat[a, b]), int(corr[a, b])] for a, b in np.vstack([w, rr.integers(0, N, (40, 2))])], spline=[[float(a), float(b), float(c)] for a, b, c in zip(x, zc, spline(h.astype(float), x, zc))], photo=[[int(a), int(b), *map(int, rgb[a, b]), *map(int, o2[a, b])] for a, b in pp],
        tree=[float(v) for v in d['trees'][:, :3].astype(float).sum(0)], tris=int(sum(p['nt'] for p in parts)), area=float(sum(np.linalg.norm(np.cross(Q[f[:, 1]] - Q[f[:, 0]], Q[f[:, 2]] - Q[f[:, 0]]).astype(float), axis=1).sum() / 2 for _, Q, f, _ in jobs))), open(f'{D}/check_{mid}.json', 'w'))
    size = sum(os.path.getsize(f) for f in glob.glob(f'{out}/*')); return f'{mid:11s} {size/1e6:.2f} MB  {n + 1:2d} values  {len(parts)} scenery meshes  photos {[len(b) // 1024 for b in z]} KB  snow {meta["snow"]} rock {meta["rock"]}  {time.time() - t0:.0f}s'

# ---------------------------------------------------------------- props and trees
unit = lambda v: v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-9)
FAR = dict(Rock_A=130, Rock_B=130, Rock_C=130, Kicker_1=200, Kicker_2=200, Kicker_3=200, Rail=140, StartGate=900, FinishGate=900, PisteMarker=60, TrailSign=120, Net=40, LiftTower=420, LiftStation=900,
           Chair=220, Gondola=260, Lodge=2600, Cabin=1500, SnowGun=220, Snowcat=800,      # triangles of the copy seen from far away
           Rider_Torso=1000, Rider_Pelvis=350, Rider_Thigh=280, Rider_Shin=260, Rider_UpperArm=240, Rider_Forearm=200, Rider_Hand=220, Rider_Head=300, Pole=70,
           **{f'Helmet_{i}': 380 for i in range(1, 6)}, **{f'Goggles_{i}': 200 for i in range(1, 5)}, **{f'Ski_{i}': 420 for i in range(1, 8)}, **{f'Board_{i}': 620 for i in range(1, 8)})      # and of other players' riders
def far(name, parts):
    """One simplified mesh with everything painted on (one more for the pieces recoloured in game). parts: (info, positions, triangles, colours, normals)."""
    import bpy
    from scipy.spatial import cKDTree
    out = []; tris = sum(len(q[2]) for q in parts); rng = np.random.default_rng(1)
    if name == 'Net':       # too fine to simplify: seven cords and three poles
        P = []; box = [((-6, z - .05), (6, z + .05), (214, 98, 32)) for z in np.linspace(.4, 4.8, 7)] + [((x - .07, -2), (x + .07, 5.1), (226, 196, 60)) for x in (-6, 0, 6)]
        for (a, b), (c, e), k in box: P += [[(a, b, 0), (c, b, 0), (c, e, 0)], [(a, b, 0), (c, e, 0), (a, e, 0)], [(a, b, 0), (c, e, 0), (c, b, 0)], [(a, b, 0), (a, e, 0), (c, e, 0)]]
        P = np.array(P, float); return [(0, P.reshape(-1, 3), np.repeat(np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]), 3, 0), np.arange(len(P) * 3).reshape(-1, 3), np.repeat([k for *_, k in box], 12, 0))]
    for tint in sorted({q[0].get('tint', 0) for q in parts}):
        g = [q for q in parts if q[0].get('tint', 0) == tint]; V = np.vstack([q[1] for q in g]); C = np.vstack([q[3] * (.55 if q[0].get('trans', 0) > .2 else 1) for q in g]); Q = np.vstack([q[4] for q in g]); o = np.cumsum([0] + [len(q[1]) for q in g]); F = np.vstack([q[2] + a for q, a in zip(g, o)])
        n = max(8, round(FAR[name] * len(F) / tris)); w, inv = np.unique(np.round(V * 500).astype(np.int64), axis=0, return_inverse=True); w = w / 500; T = inv.ravel()[F]; T = T[(T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 0] != T[:, 2])]
        me = bpy.data.meshes.new('far'); me.from_pydata(w.tolist(), [], T.tolist()); ob = bpy.data.objects.new('far', me); bpy.context.scene.collection.objects.link(ob); m = ob.modifiers.new('d', 'DECIMATE'); m.ratio = min(1, n / len(T)); m.use_collapse_triangulate = True
        e = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh(); P = np.array([v.co[:] for v in e.vertices]); G = np.array([f.vertices[:] for f in e.polygons]); bpy.data.objects.remove(ob); P = np.clip(P[G], V.min(0), V.max(0)); N = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]); k = np.linalg.norm(N, axis=1) > 1e-5; P, N = P[k], N[k]
        ar = np.linalg.norm(np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]), axis=1); f = F[rng.choice(len(F), 60000, p=ar / ar.sum())]; r = rng.dirichlet((1, 1, 1), len(f))[..., None]; ps, cs, ns = [(X[f] * r).sum(1) for X in (V, C, Q)]     # colours and normals from evenly spread points
        N = np.repeat(unit(N), 3, 0); c = P.mean(1, keepdims=True); _, i = cKDTree(np.c_[ps, unit(ns) * .4]).query(np.c_[(P * .85 + c * .15).reshape(-1, 3), N * .4], k=5); n = unit(ns[i].mean(1)); n = np.where((n * N).sum(1, keepdims=True) > .3, n, N)
        out.append((tint, P.reshape(-1, 3), n, np.arange(len(P) * 3).reshape(-1, 3), cs[i].mean(1).round().astype(np.int64)))
    return out
def assets():
    out = f'{ROOT}/data/assets'; shutil.rmtree(out, ignore_errors=True); os.makedirs(out); A, blob, off, tex = {}, [], 0, {}
    f = f'{D}/props.npz'; d = np.load(f) if os.path.exists(f) else None; head = json.loads(str(d['head'])) if d else {}
    if 'assets' in head:
        raw = d['blob'].tobytes()
        for name, parts in head['assets'].items():
            A[name] = []; keep = []
            for p in parts:
                nv, nt, o = p['nv'], p['nt'], p['o']; q = np.frombuffer(raw, '<u2', 3 * nv, o).reshape(-1, 3) / 65535; o += 6 * nv; nr = np.frombuffer(raw, np.int8, 3 * nv, o).reshape(-1, 3) / 127; o += 3 * nv; uv = np.frombuffer(raw, '<u2', 2 * nv, o).reshape(-1, 2) / 65535; o += 4 * nv
                col = np.frombuffer(raw, np.uint8, 3 * nv, o).reshape(-1, 3); o += 3 * nv; tri = np.frombuffer(raw, '<u2', 3 * nt, o).reshape(-1, 3).astype(np.int64); P = np.array(p['lo']) + q * np.array(p['sz']); u = p.get('uv') or [0, 0, 1, 1]; plain = bool((col == col[0]).all())
                h, b = pack_mesh(P, nr, tri, np.array(u[:2]) + uv * np.array(u[2:]), None if plain else col, sort=False); h |= {k: p[k] for k in ('m', 'tex', 'alpha', 'two', 'tint', 'refl', 'trans') if p.get(k)}; h |= dict(c=col[0].tolist() if plain else [255, 255, 255], avg=col.mean(0).round().astype(int).tolist(), o=off); A[name].append(h); blob.append(b); off += len(b); keep.append((p, P, tri, col if not p.get('tex') or f"tex_{p['tex']}" not in d.files else (lambda T, w: (col * (T[np.clip((w[:, 1] * T.shape[0]).astype(int), 0, T.shape[0] - 1), np.clip((w[:, 0] * T.shape[1]).astype(int), 0, T.shape[1] - 1), :3] / 255.)).astype(np.uint8))(d[f"tex_{p['tex']}"], np.array(u[:2]) + uv * np.array(u[2:])), nr))
            if name in FAR:
                A[name + '_Far'] = []
                for tint, P, nr, tri, col in far(name, keep): h, b = pack_mesh(P, nr, tri, None, col, sort=False); A[name + '_Far'].append(h | dict(m='SmoothPlastic', c=[255] * 3, avg=col.mean(0).round().astype(int).tolist(), o=off) | (dict(tint=tint) if tint else {})); blob.append(b); off += len(b)
        for k in d.files:
            if k.startswith('tex_'): tex[k[4:]] = d[k]
    t = np.load(f'{D}/trees.npz'); th = json.loads(str(t['head'])); tex['trees'], tex['treesfar'] = t['atlas'], t['far']
    for s in th['species']:
        V, NR, U, F = t[f'{s}_v'], t[f'{s}_n'], t[f'{s}_u'], t[f'{s}_f'].astype(np.int64); h, b = pack_mesh(V, NR, F, U, sort=False); A[f'Tree_{s}'] = [h | dict(m='SmoothPlastic', tex='trees', alpha=1, two=1, c=[255] * 3, avg=[120, 140, 135], o=off)]; blob.append(b); off += len(b)
        x, y, w, hh, W, H = th['far'][s]; P, Q, UV, G = [], [], [], []        # three crossed pictures; soft upward normals so no card flashes
        for i in range(3):
            a = i * np.pi / 3; c, n = np.cos(a), np.sin(a); base = len(P)
            for sx, v in ((-1, 1), (1, 1), (1, 0), (-1, 0)): P.append((sx * W * c, (1 - v) * H - .3, sx * W * n)); Q.append((sx * c * .55, .75, sx * n * .55)); UV.append(((x + 1 + (sx + 1) / 2 * (w - 2)) / 1024, (y + 1 + v * (hh - 2)) / 1024))
            G += [(base, base + 1, base + 2), (base, base + 2, base + 3)]
        h, b = pack_mesh(np.array(P, float), np.array(Q, float), np.array(G), np.array(UV), sort=False); A[f'TreeFar_{s}'] = [h | dict(m='SmoothPlastic', tex='treesfar', alpha=1, two=1, c=[255] * 3, avg=[120, 140, 135], o=off)]; blob.append(b); off += len(b)
    n = write(out, 'mesh', b''.join(blob)); info = {}
    for k, a in sorted(tex.items()):
        al = a[..., 3] if a.shape[-1] == 4 else None; z = codec.encode(a[..., :3], .8 if k in ('trees', 'treesfar') else 1.0, al); c = write(out, f'tex_{k}', z, True); n += c; info[k] = dict(w=a.shape[1], h=a.shape[0], n=c)
    s = json.dumps(dict(assets=A, textures=info, files=n + 1, species=th['species']), separators=(',', ':')); assert len(s) < 190000, len(s); open(f'{out}/head.txt', 'w').write(s)
    size = sum(os.path.getsize(f) for f in glob.glob(f'{out}/*')); return f'assets      {size/1e6:.2f} MB  {n + 1} values  {len(A)} assets  {sum(p["nt"] for q in A.values() for p in q)} triangles  textures {list(info)}' + ('' if 'assets' in head else '   (props.npz v2 not there yet: trees only)')

# ---------------------------------------------------------------- the always-loaded index
def lua(v):
    if isinstance(v, str): return json.dumps(v, ensure_ascii=False)
    if isinstance(v, dict): return '{ ' + ', '.join(f'{k} = {lua(x)}' for k, x in v.items()) + ' }'
    if isinstance(v, (list, tuple)): return '{ ' + ', '.join(lua(x) for x in v) + ' }'
    return repr(v)
def index():
    rows = []
    for m in MOUNTAINS:
        d = np.load(f'{D}/built_{m["id"]}.npz'); q = json.loads(str(d['meta'])); tr = []
        for t in q['trails']:
            p = np.array(t['pts']); k = np.unique(np.r_[np.arange(0, len(p), 4), len(p) - 1]); tr.append(dict(name=t['name'], diff=t['diff'], length=t['real_len'], drop=t['real_drop'], jumps=len(t['jumps']), path=p[k][:, [0, 2]].round().astype(int).ravel().tolist()))
        th = np.asarray(d['itex']).reshape(256, 4, 256, 4, 3).mean((1, 3)).astype(np.uint8); metre = lambda y: int(round((y - 100) / 1.35 + q['emin']))
        rows.append(dict(id=m['id'], name=q['name'], place=q['place'], lat=round(q['lat'], 4), lon=round(q['lon'], 4), topMetres=metre(q['top']), baseMetres=metre(float(d['H'][d['corr'].astype(bool)].min())), trails=tr, lifts=[dict(name=l['name'], kind=l['kind'], a=[round(v) for v in l['a']], b=[round(v) for v in l['b']]) for l in q['lifts']], thumb=base64.b64encode(codec.encode(th, 2.0)).decode()))
    body = ',\n'.join('\t' + lua(r) for r in rows); f = f'{ROOT}/shared/Generated'; os.makedirs(f, exist_ok=True)
    s = f'''--!strict
-- Written by pipeline/export_luau.py. Real trails and lifts (c) OpenStreetMap contributors, ODbL. Photos: modified Copernicus Sentinel-2 data.
-- path: x, z pairs in studs (1 stud = 1 m), top to bottom. thumb: 256 x 256 photo of the play square, north up, for Codec.image(Codec.inflate({{ thumb }})).
export type Trail = {{ name: string, diff: string, length: number, drop: number, jumps: number, path: {{ number }} }}
export type Lift = {{ name: string, kind: string, a: {{ number }}, b: {{ number }} }}
export type Mountain = {{ id: string, name: string, place: string, lat: number, lon: number, topMetres: number, baseMetres: number, trails: {{ Trail }}, lifts: {{ Lift }}, thumb: string }}
local list: {{ Mountain }} = {{
{body},
}}
local byId: {{ [string]: Mountain }} = {{}}
for _, m in list do byId[m.id] = m end
return {{ list = list, byId = byId }}
'''
    open(f'{f}/MountainIndex.luau', 'w').write(s); return f'index       {len(s) / 1e3:.0f} KB  {sum(len(r["trails"]) for r in rows)} trails'

if __name__ == '__main__':
    a = sys.argv[1:]; ids = [m['id'] for m in MOUNTAINS]; jobs = [i for i in ids if not a or i in a]
    if not a or 'index' in a: print(index(), flush=True)
    if not a or 'assets' in a: print(assets(), flush=True)
    if jobs:
        with ProcessPoolExecutor(3) as ex:
            for r in ex.map(pack, jobs): print(r, flush=True)
    print(f'total {sum(os.path.getsize(f) for f in glob.glob(ROOT + "/data/**/*.txt", recursive=True)) / 1e6:.1f} MB')
