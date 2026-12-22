"""Blender build of one mountain. Runs with Blender's own Python module (pip install bpy).

  real elevation -> groomed pistes, moguls, rollers, cliffs -> trees where the real forests are
  -> surrounding peaks decimated and AO-baked in Blender -> cache/built_<id>.npz (read by export_luau.py)

Axes: Roblox studs, +X east, +Z south, +Y up. 1 stud = 1 metre across; heights are x1.35.
"""
import json, math, re, sys, time
import numpy as np
from scipy.ndimage import gaussian_filter, map_coordinates, distance_transform_edt, label
from scipy.spatial import cKDTree
from PIL import Image, ImageDraw
from geo import *
from mountains import *

HALF = SIZE / 2
WIDTH = dict(novice=66, easy=62, intermediate=52, advanced=44, expert=38, freeride=40, extreme=30)
TREELINE = dict(deervalley=3000, niseko=1050, courchevel=2150, valthorens=2100, kitzbuehel=1850, whistler=1900, zermatt=2300, verbier=2150, jackson=3050, chamonix=2050)

def noise(shape, beta, rng, lo=0):
    """Fractal noise with unit variance; beta is roughness falloff, lo drops the longest waves."""
    f = np.hypot(np.fft.fftfreq(shape[0])[:, None], np.fft.rfftfreq(shape[1])[None]); f[0, 0] = 1
    a = f ** -beta; a[f < lo] = 0
    z = np.fft.irfft2(a * np.exp(2j * np.pi * rng.random(f.shape)), s=shape)
    return z / z.std()

def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)

def resample(p, step):
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]; n = max(4, int(round(s[-1] / step)))
    t = np.linspace(0, s[-1], n + 1); return np.c_[np.interp(t, s, p[:, 0]), np.interp(t, s, p[:, 1])]

def smooth_line(p, sig):
    q = np.c_[gaussian_filter(p[:, 0], sig, mode='nearest'), gaussian_filter(p[:, 1], sig, mode='nearest')]
    w = np.minimum(np.arange(len(p)), np.arange(len(p))[::-1]) / (2 * sig); w = np.clip(w, 0, 1)[:, None]
    return p * (1 - w) + q * w

def min_slope(y, step, m):
    """Same start and finish height, but every step goes downhill by at least m."""
    d = np.maximum(-np.diff(y), 0); tot = y[0] - y[-1]; m = min(m, .55 * tot / (len(d) * step)) * step
    ex = np.maximum(d - m, 0); room = tot - m * len(d); d = m + ex * (room / max(ex.sum(), 1e-6))
    return y[0] - np.r_[0, np.cumsum(d)]

def raster(polys, latlon):
    """Polygons (WKB hex) -> 0/1 mask on the height grid, holes ignored."""
    la0, lo0 = latlon; im = Image.new('L', (N, N)); dr = ImageDraw.Draw(im)
    for h in polys:
        for t, g in wkb_lines(h):
            if t != 'poly' or len(g) < 3: continue
            g = np.array(g); x = (g[:, 0] - lo0) * mlon(la0); z = -(g[:, 1] - la0) * MLAT
            dr.polygon([((a + HALF) / CELL, (b + HALF) / CELL) for a, b in zip(x, z)], fill=1)
    return np.asarray(im).astype(bool)

def build(mid):
    t0 = time.time(); m = next(x for x in MOUNTAINS if x['id'] == mid); rng = np.random.default_rng(sum(map(ord, mid)))
    sel = json.load(open(f'{D}/sel_{mid}.json')); cov = json.load(open(f'{D}/cover_{mid}.json')); la0, lo0 = sel['lat'], sel['lon']
    ax = -HALF + CELL * np.arange(N); X, Z = np.meshgrid(ax, ax)
    pad = 3200; dem = Dem(la0 - pad / MLAT, lo0 - pad / mlon(la0), la0 + pad / MLAT, lo0 + pad / mlon(la0), 14)
    elev = lambda x, z: dem.at(la0 - np.asarray(z) / MLAT, lo0 + np.asarray(x) / mlon(la0))
    E = gaussian_filter(elev(X, Z), 1.3); emin = float(E.min()); H = (E - emin) * VERT + 100
    at = lambda F, x, z: map_coordinates(F, [(np.asarray(z) + HALF) / CELL, (np.asarray(x) + HALF) / CELL], order=1, mode='nearest')

    # ---- wind-shaped relief away from the pistes
    g = np.hypot(*np.gradient(H, CELL)); steep = smoothstep(.75, 1.5, g)
    H = H + 1.8 * noise((N, N), 1.6, rng, 1 / 60) + steep * (6.5 * np.abs(noise((N, N), 1.15, rng, 1 / 40)) - 4)

    # ---- groom every chosen piste into the ground
    trails, dist, groom = [], np.full((N, N), 1e9), np.zeros((N, N), bool); grid = np.c_[X.ravel(), Z.ravel()]
    order = sorted(sel['trails'], key=lambda t: list(WIDTH).index(t['diff']) if t['diff'] in WIDTH else 2)[::-1]
    for t in order:
        W = WIDTH.get(t['diff'], 50); wild = t['diff'] in ('expert', 'freeride', 'extreme')
        p = np.array(t['p'], float) * [1, -1]; p = resample(smooth_line(resample(p, 8), 2.2), 8)
        y = gaussian_filter(at(H, *p.T), 1.6 if wild else 3.2, mode='nearest')
        y = min_slope(y, 8, .1 if wild else .075); y = gaussian_filter(y, 1.5, mode='nearest')
        fine = resample(p, 2); s = np.linspace(0, len(p) - 1, len(fine)); fy = np.interp(s, np.arange(len(p)), y)
        tan = np.gradient(fine, axis=0); tan /= np.hypot(*tan.T)[:, None] + 1e-9
        ang = np.unwrap(np.arctan2(tan[:, 1], tan[:, 0])); curv = gaussian_filter(np.gradient(ang) / 2, 8)
        slope = np.clip(-np.gradient(fy) / 2, 0, 2)
        d, i = cKDTree(fine).query(grid, distance_upper_bound=W / 2 + 130); ok = np.isfinite(d); i = np.where(ok, i, 0)
        off = grid - fine[i]; side = -off[:, 0] * tan[i, 1] + off[:, 1] * tan[i, 0]   # + = right of travel
        along = i * 2.0
        tgt = fy[i] - side * np.clip(curv[i] * 9, -.16, .16) * (np.abs(side) < W)   # banked turns: outside edge high
        if t['diff'] in ('advanced', 'expert', 'extreme', 'freeride'):
            k = smoothstep(.22, .34, slope[i]) * smoothstep(W / 2 + 6, W / 2 - 6, d) * smoothstep(60, 140, along)
            tgt = tgt + k * (1.5 if t['diff'] == 'advanced' else 1.9) * np.cos(2 * np.pi * side / 34) * np.cos(2 * np.pi * along / 36)
        else:
            k = smoothstep(.12, .2, slope[i]) * smoothstep(80, 200, along)
            tgt = tgt + k * 2.2 * np.sin(2 * np.pi * along / 170)
        delta = np.abs(tgt - H.ravel()); edge = np.clip(26 + 1.3 * np.where(ok, delta, 0), 26, 110)
        w = np.where(ok, 1 - smoothstep(0, 1, (d - W / 2) / edge), 0) * (.88 if wild else 1)
        H = (H.ravel() * (1 - w) + np.where(ok, tgt, 0) * w).reshape(N, N)
        dd = np.where(ok, d, 1e9).reshape(N, N); dist = np.minimum(dist, dd - W / 2); groom |= (dd < W / 2) & (not wild)
        trails.append(dict(t=t, p=p, w=W))
    near = smoothstep(14, 0, dist); H = H * (1 - .5 * near) + gaussian_filter(H, .8) * .5 * near
    allpts = np.vstack([t['p'] for t in trails]); far = cKDTree(allpts).query(grid)[0].reshape(N, N)

    # ---- what the ground is made of: 0 powder, 1 groomed, 2 rock, 3 ice
    g = np.hypot(*np.gradient(gaussian_filter(H, .7), CELL)); n1 = noise((N, N), 1.3, rng, 1 / 50)
    lr = lambda kind, k: raster([h for s, h in cov.get(kind, []) if s == k], (la0, lo0))
    rockp, glac, forest = lr('land', 'rock'), lr('land', 'glacier') | lr('land_cover', 'snow'), lr('land', 'forest')
    if forest.mean() < .02: forest |= lr('land_cover', 'forest')
    mat = np.zeros((N, N), np.uint8); mat[(g + .16 * n1 > 1.28) | (rockp & (g + .2 * n1 > .72))] = 2
    mat[(mat == 0) & glac & (n1 > 1.0) & (g < .7)] = 3
    mat[dist < 9] = 0; mat[groom] = 1
    mat[(dist < -4) & ~groom & (g > .75) & (n1 > 1.25)] = 3            # icy patches on the expert steeps

    # ---- all other mapped pistes stay open snow (no trees)
    im = Image.new('L', (N, N)); dr = ImageDraw.Draw(im)
    for kind, q in sel['pistes']:
        c = [((a + HALF) / CELL, (-b + HALF) / CELL) for a, b in q]
        if kind == 'poly' and len(c) > 2: dr.polygon(c, fill=1)
        elif len(c) > 1: dr.line(c, fill=1, width=4)
    openp = np.asarray(im).astype(bool)

    # ---- trees: jittered grid inside real forest, thinning toward the tree line
    tl = (TREELINE[mid] - emin) * VERT + 100; sp = 16
    gx, gz = np.meshgrid(np.arange(-HALF + 30, HALF - 30, sp), np.arange(-HALF + 30, HALF - 30, sp))
    tx = (gx + rng.uniform(-.48, .48, gx.shape) * sp).ravel(); tz = (gz + rng.uniform(-.48, .48, gz.shape) * sp).ravel()
    at0 = lambda F: F[np.clip(((tz + HALF) / CELL + .5).astype(int), 0, N - 1), np.clip(((tx + HALF) / CELL + .5).astype(int), 0, N - 1)]
    ty = at(H, tx, tz); dens = smoothstep(tl + 60, tl - 260, ty) * np.where(at0(n1) > -.9, 1, .35)
    ok = at0(forest) & ~at0(openp) & (at0(dist) > 7) & (at0(g) < 1.15) & (at0(mat) != 2) & (rng.random(len(tx)) < dens)
    lone = ~at0(openp) & (at0(dist) > 9) & (at0(g) < .9) & (at0(mat) == 0) & (ty < tl + 40) & (rng.random(len(tx)) < .035)
    ok = (ok | lone) & (at0(far) < 460); keep = rng.random(len(tx)) < np.clip(1.25 - at0(far) / 420, .25, 1); ok &= keep; idx = np.flatnonzero(ok)
    if len(idx) > 6000: idx = rng.choice(idx, 6000, replace=False, p=(lambda w: w / w.sum())(1 / (30 + at0(far)[idx])))
    hi = np.clip((tl - ty[idx]) / (420), 0, 1); trees = np.c_[tx[idx], ty[idx], tz[idx], (.8 + 1.0 * hi) * rng.uniform(.75, 1.35, len(idx)), rng.uniform(0, 256, len(idx)), rng.random(len(idx))]

    # ---- boulders along cliffs and the edges of steep runs
    c = np.argwhere((mat == 2) & (far < 260) & (dist > 16)); c = c[rng.random(len(c)) < min(1, 420 / max(len(c), 1))]
    c2 = np.argwhere((mat == 0) & (far < 140) & (dist > 12) & (g > .5) & (n1 > .9)); c2 = c2[rng.random(len(c2)) < min(1, 160 / max(len(c2), 1))]
    c = np.vstack([c, c2]); rx = ax[c[:, 1]] + rng.uniform(-3, 3, len(c)); rz = ax[c[:, 0]] + rng.uniform(-3, 3, len(c))
    rocks = np.c_[rx, at(H, rx, rz), rz, rng.uniform(.5, 1.9, len(c)) ** 1.5, rng.uniform(0, 256, len(c)), rng.random(len(c))]

    # ---- trail records: centre line on the finished surface, jumps where the pitch and line allow
    out = []
    for t in sel['trails']:
        r = next(q for q in trails if q['t'] is t); p = resample(r['p'], 16); y = at(H, *p.T); k0 = int(np.argmax(y[:len(y) // 4])); p, y = (p[k0:], y[k0:]) if y[k0] - y[0] > 2 else (p, y); L = len(p) * 16     # start on the crest, never with a climb
        tan = np.gradient(p, axis=0); a = np.unwrap(np.arctan2(tan[:, 1], tan[:, 0])); bend = np.abs(gaussian_filter(np.gradient(a), 2)); sl = gaussian_filter(-np.gradient(y) / 16, 2)
        k, last = [], 9
        for i in range(10, len(p) - 14):
            if i - last >= (24 if t['diff'] in ('novice', 'easy') else 20) and bend[i - 2:i + 7].max() < .11 and .09 < sl[i:i + 9].mean() < .62 and rng.random() < .75:
                size = 0 if t['diff'] in ('novice', 'easy') else (1 if t['diff'] == 'intermediate' else int(rng.integers(1, 3))); off = rng.uniform(-.22, .22) * r['w']
                nx, nz = -math.sin(a[i]), math.cos(a[i]); kind = 1 if (t['diff'] in ('easy', 'novice', 'intermediate') and rng.random() < .3) else 0
                k.append([round(p[i, 0] + nx * off, 1), round(p[i, 1] + nz * off, 1), round(math.atan2(math.cos(a[i]), math.sin(a[i])), 3), size, kind]); last = i
        out.append(dict(name=t['name'], diff=t['diff'], width=r['w'], real_len=round(t['len']), real_drop=round(t['drop']), pts=np.c_[p[:, 0], y, p[:, 1]].round(1).tolist(), jumps=k))

    # ---- lifts that serve this window
    lifts, seen = [], set()
    for l in sorted(sel['lifts'], key=lambda l: -math.dist(*l['p'])):
        if l['kind'] not in ('chair_lift', 'gondola', 'cable_car', 'mixed_lift', 'funicular') or re.search(r'stillgelegt|summer|disused', l['name'], re.I) or l['name'] in seen: continue
        q = np.array(l['p']) * [1, -1]; y = at(H, *q.T); q, y = (q, y) if y[0] < y[1] else (q[::-1], y[::-1]); ln = float(np.hypot(*(q[1] - q[0])))
        if ln < 350 or y[1] - y[0] < 60 or at(far, *q.T).max() > 420: continue
        seen.add(l['name']); lifts.append(dict(name=l['name'], kind='gondola' if l['kind'] in ('gondola', 'cable_car', 'funicular') else 'chair', a=[round(q[0, 0], 1), round(q[0, 1], 1)], b=[round(q[1, 0], 1), round(q[1, 1], 1)]))
        if len(lifts) == 5: break

    # ---- scenery: ground around the detailed corridor plus the peaks beyond, decimated in Blender
    corr = far < 350; lab, k = label(~corr); small = np.isin(lab, 1 + np.flatnonzero(np.bincount(lab.ravel())[1:] < 4200)); corr = corr | small   # fill pockets between pistes
    inside = distance_transform_edt(corr) * CELL
    HQ = np.where((far < 420) | corr, H, gaussian_filter(H, 3)); HQ = HQ - np.where(corr, 15 * smoothstep(56, 0, inside), 0)   # the detailed ground dives under the scenery at its rim
    sat = np.load(f'{D}/sat_{mid}.npz'); white = photo_white(sat); wood = forest & ~openp
    inner = build_inner(H, inside, None); outer = build_outer(la0, lo0, emin, H, float(np.median(H)), sat, white); photo = ground_photo(sat, white, rng, wood, mat == 2)
    np.savez_compressed(f'{D}/built_{mid}.npz', H=HQ.astype(np.float32), mat=mat, corr=corr, trees=trees.astype(np.float32), rocks=rocks.astype(np.float32),
        iv=inner[0], if_=inner[1], in_=inner[2].astype(np.float32), ov=outer[0], of=outer[1], on=outer[2].astype(np.float32), itex=photo, otex=outer[3],
        meta=json.dumps(dict(id=mid, name=m['name'], place=m['place'], lat=la0, lon=lo0, emin=emin, treeline=tl, trails=out, lifts=lifts, top=float(H.max()), sun=[round(float(q), 1) for q in sat['sun']], photo=str(sat['date'])), ensure_ascii=False))
    print(f'{mid:11s} {time.time()-t0:5.1f}s height {H.min():.0f}-{H.max():.0f} trees {len(trees)} rocks {len(rocks)} lifts {len(lifts)} jumps {sum(len(t["jumps"]) for t in out)} rock {100*(mat[corr]==2).mean():.0f}% corridor {100*corr.mean():.0f}% inner {len(inner[1])}f outer {len(outer[1])}f', flush=True)

def decimate(name, V, F, faces):
    """Collapse a dense mesh to `faces` triangles with Blender; normals and shape stay those of the dense surface."""
    import bpy
    bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; me = bpy.data.meshes.new(name)
    me.vertices.add(len(V)); me.vertices.foreach_set('co', np.c_[V[:, 0], -V[:, 2], V[:, 1]].astype(np.float32).ravel())   # Blender: Z up, north = +Y
    me.loops.add(F.size); me.loops.foreach_set('vertex_index', F.astype(np.int32).ravel()); me.polygons.add(len(F)); me.polygons.foreach_set('loop_start', np.arange(0, F.size, F.shape[1], dtype=np.int32)); me.update(calc_edges=True)
    dn = np.empty(len(V) * 3, np.float32); me.vertices.foreach_get('normal', dn); dn = dn.reshape(-1, 3)
    ob = bpy.data.objects.new(name, me); sc.collection.objects.link(ob); bpy.context.view_layer.objects.active = ob; ob.select_set(True)
    md = ob.modifiers.new('Decimate', 'DECIMATE'); md.ratio = faces / (len(F) * (F.shape[1] - 2)); md.use_collapse_triangulate = True; bpy.ops.object.modifier_apply(modifier='Decimate')
    me = ob.data; nv = len(me.vertices); v = np.empty(nv * 3, np.float32); me.vertices.foreach_get('co', v); v = v.reshape(-1, 3)
    f = np.empty(len(me.polygons) * 3, np.int32); me.polygons.foreach_get('vertices', f); f = f.reshape(-1, 3)
    P = np.c_[v[:, 0], v[:, 2], -v[:, 1]]; _, i = cKDTree(V).query(P, k=3); nn = dn[i].mean(1); nn = np.c_[nn[:, 0], nn[:, 2], -nn[:, 1]]; nn /= np.linalg.norm(nn, axis=1)[:, None] + 1e-9
    return P, f, np.where(nn[:, 1:2] < 0, -nn, nn)

def tone(a, white):
    """Satellite reflectance -> photo look: open shadows, snow just under pure white so its shape still shows."""
    v = np.clip(a / white, 0, 1.25); v = np.where(v > .9, .9 + .1 * np.tanh((v - .9) / .1), v)
    c = .05 + .9 * v ** .52; lum = c.mean(-1, keepdims=True); c = lum + (c - lum) * 1.18
    k = smoothstep(.36, .6, lum) * smoothstep(.93, .7, lum); c = c + (np.array([.80, .84, .89], np.float32) - c) * .55 * k     # bare spring fields in the valleys get their snow back, forest stays dark
    warm = np.clip(c[..., :1] - c[..., 2:], 0, .2); return np.clip(c + warm * np.array([-.35, -.05, .45], np.float32), 0, 1)

def photo_white(sat):
    a = sat['inner'].astype(np.float32); lum = a.mean(-1); return np.array([np.percentile(a[..., k][lum > np.percentile(lum, 70)], 88) for k in range(3)], np.float32)

def build_inner(H, inside, look):
    import bpy; from mathutils.bvhtree import BVHTree
    n = N; hs = gaussian_filter(H, .8) - 11 * smoothstep(56, 130, inside); a = -HALF + CELL * np.arange(n); X, Z = np.meshgrid(a, a)
    V = np.c_[X.ravel(), hs.ravel(), Z.ravel()]; i = np.arange(n - 1); I, J = np.meshgrid(i, i, indexing='ij'); k = (I * n + J).ravel()
    deep = (inside > 260); cut = deep[:-1, :-1].ravel() & deep[1:, 1:].ravel() & deep[:-1, 1:].ravel() & deep[1:, :-1].ravel(); k = k[~cut]     # nothing needed under the middle of the play area
    used = np.zeros(len(V), bool); Q = np.c_[k, k + n, k + n + 1, k + 1]; used[Q.ravel()] = True; remap = np.cumsum(used) - 1
    P, F, nr = decimate('Ground', V[used], remap[Q], 40000)
    q = np.argwhere((inside[::3, ::3] > 72) & (inside[::3, ::3] < 280)) * 3; px, pz = -HALF + CELL * q[:, 1], -HALF + CELL * q[:, 0]; lim = H[q[:, 0], q[:, 1]] - 5
    for _ in range(7):                                                      # push any triangle that pokes through back down
        t = BVHTree.FromPolygons(P.tolist(), F.tolist()); low = np.zeros(len(P)); bad = 0
        for x, z, l in zip(px.tolist(), pz.tolist(), lim.tolist()):
            hit = t.ray_cast((x, 9000, z), (0, -1, 0))
            if hit[0] is not None and hit[0][1] > l: bad += 1; f = F[hit[2]]; low[f] = np.maximum(low[f], hit[0][1] - l + .5)
        if not bad: break
        P[:, 1] -= low
    return P.astype(np.float32), F, nr

SHOW0, SHOW1 = .93, 2.87
def build_outer(la0, lo0, emin, H, yref, sat, white):
    """Real peaks out to 18 km, pulled in toward the player but the same size on the horizon, wearing their own satellite photo."""
    far = 26000; A, R = 1600, 260
    d12 = Dem(la0 - 9500 / MLAT, lo0 - 9500 / mlon(la0), la0 + 9500 / MLAT, lo0 + 9500 / mlon(la0), 12)
    d10 = Dem(la0 - far * 1.05 / MLAT, lo0 - far * 1.05 / mlon(la0), la0 + far * 1.05 / MLAT, lo0 + far * 1.05 / mlon(la0), 11)
    th = np.arange(A) / A * 2 * np.pi; sq = 1 / np.maximum(np.abs(np.cos(th)), np.abs(np.sin(th))); bx, bz = np.cos(th) * sq, np.sin(th) * sq   # square outline
    r = np.r_[.93, .965, np.geomspace(1, far / HALF / 1.42, R)]; show = 1 + .95 * np.log(np.maximum(r, 1)); show[:2] = r[:2]
    rx, rz = bx[None] * r[:, None] * HALF, bz[None] * r[:, None] * HALF; la, lo = la0 - rz / MLAT, lo0 + rx / mlon(la0)
    big = np.maximum(np.abs(rx), np.abs(rz)); w = smoothstep(7200, 9000, big); e = d12.at(la, lo) * (1 - w) + d10.at(la, lo) * w
    y = (e - emin) * VERT + 100; Hs = gaussian_filter(H, .8); hin = map_coordinates(Hs, [(rz + HALF) / CELL, (rx + HALF) / CELL], order=1, mode='nearest'); w = smoothstep(HALF, HALF + 300, big); y = hin * (1 - w) + y * w
    y = yref + (y - yref) * (show / np.maximum(r, 1))[:, None] - 17 * smoothstep(1.12, 1, r)[:, None]; y[0] -= 34; y[1] -= 14
    V = np.c_[(bx[None] * show[:, None] * HALF).ravel(), y.ravel(), (bz[None] * show[:, None] * HALF).ravel()]
    a = np.arange(A); b = (a + 1) % A; k = np.arange(len(r) - 1)[:, None] * A; F = np.stack([k + a, k + A + a, k + A + b, k + b], -1).reshape(-1, 4)[:, ::-1]
    P, F, nr = decimate('Peaks', V, F, 56000)
    # one photo per side (E, S, W, N): u runs along the side, v runs outward
    T = 1024; u = ((np.arange(T) + .5) / T - .5) * 2.08; v = SHOW0 + (np.arange(T) + .5) / T * (SHOW1 - SHOW0); U, W = np.meshgrid(u, v)
    real = np.where(W > 1, np.exp((W - 1) / .95), W) * HALF; out = []; img = sat['outer']; px = 2 * 18600 / img.shape[0]; inn = sat['inner']
    for sx, sz in ((1, 0), (0, 1), (-1, 0), (0, -1)):
        x = real * (sx if sx else U * -sz); z = real * (sz if sz else U * sx)
        g = np.stack([map_coordinates(img[..., c].astype(np.float32), [(z + 18600) / px - .5, (x + 18600) / px - .5], order=1, mode='nearest') for c in range(3)], -1)
        g2 = np.stack([map_coordinates(inn[..., c].astype(np.float32), [(z + 2700) / 10 - .5, (x + 2700) / 10 - .5], order=1, mode='nearest') for c in range(3)], -1); k = smoothstep(2690, 2600, np.maximum(np.abs(x), np.abs(z)))[..., None]
        out.append((tone(g * (1 - k) + g2 * k, white) * 255).astype(np.uint8))
    return P.astype(np.float32), F, nr, np.stack(out)

def ground_photo(sat, white, rng, forest, rock):
    T = 1024; a = -HALF + (np.arange(T) + .5) * SIZE / T; X, Z = np.meshgrid(a, a); inn = sat['inner'].astype(np.float32)
    g = np.stack([map_coordinates(inn[..., c], [(Z + 2700) / 10 - .5, (X + 2700) / 10 - .5], order=3, mode='nearest') for c in range(3)], -1)
    c = tone(np.maximum(g, 1), white); up = lambda M: gaussian_filter(np.asarray(Image.fromarray(M.astype(np.uint8) * 255).resize((T, T), 2)).astype(np.float32) / 255, 1.2)
    dark = 1 - smoothstep(.45, .8, c.mean(-1)); n = noise((T, T), .55, rng, 1 / 14); c = c * (1 + (.02 + .11 * dark * np.maximum(up(forest), up(rock))) * n)[..., None]     # crowns and rock ledges finer than the 10 m photo
    return (np.clip(c, 0, 1) * 255).astype(np.uint8)

if __name__ == '__main__':
    for a in sys.argv[1:]: build(a)
