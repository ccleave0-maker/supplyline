"""Real winter photos of every mountain from the Sentinel-2 satellites (10 m, open data) -> cache/sat_<id>.npz

Picks the clearest snowy day, reads the red, green and blue bands for the play square and the peaks around it.
"""
import json, re, sys, os, time
import numpy as np, requests, mgrs, rasterio
from rasterio.vrt import WarpedVRT
from rasterio.transform import from_origin
from rasterio.enums import Resampling
from concurrent.futures import ThreadPoolExecutor
from scipy.ndimage import gaussian_filter
from geo import *; from mountains import *
U = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com'; S = requests.Session(); HALFKM = 18600
PICK = dict(whistler='20260409', niseko='20230328')                                    # hand-picked day, where the automatic choice has thin cloud
EXTRA = dict(kitzbuehel=['32TQT', '33TTN'], courchevel=['31TGL', '31TGK', '31TGM'], valthorens=['31TGL', '31TGK', '31TGM'])   # tiles across the UTM zone line
MONTHS = {k: [(y, m) for y in (2022, 2023, 2024, 2025, 2026) for m in (3, 4)] for k in ('niseko', 'whistler')}
def ls(p): return re.findall(r'<Prefix>([^<]+/)</Prefix></CommonPrefixes>', S.get(f'{U}/?list-type=2&delimiter=/&prefix={p}', timeout=20).text)
def scenes(la, lo, half):
    m = mgrs.MGRS(); t = {m.toMGRS(la + a * half / MLAT, lo + b * half / mlon(la), MGRSPrecision=0) for a in (-1, 0, 1) for b in (-1, 0, 1)}
    return {t_ if isinstance(t_, str) else t_.decode() for t_ in t}
def meta(p):
    n = p.rstrip('/').split('/')[-1]
    try: d = S.get(f'{U}/{p}{n}.json', timeout=20).json()['properties']; return dict(p=p, n=n, cloud=d.get('eo:cloud_cover', 100), az=d.get('view:sun_azimuth'), el=d.get('view:sun_elevation'), date=n.split('_')[2], tile=n.split('_')[1], nodata=d.get('s2:nodata_pixel_percentage', 0))
    except Exception: return None
def read(items, band, la, lo, half, n, how=Resampling.bilinear):
    """Read one band onto an n x n local metre grid (row 0 = north), mosaicking the tiles of one day."""
    crs = f'+proj=aeqd +lat_0={la} +lon_0={lo} +units=m +datum=WGS84'; out = np.zeros((n, n), np.float32)
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tif', GDAL_HTTP_MAX_RETRY='4', GDAL_HTTP_RETRY_DELAY='1', VSI_CACHE='TRUE'):
        for it in items:
            with rasterio.open(f'/vsicurl/{U}/{it["p"]}{band}.tif') as ds, WarpedVRT(ds, crs=crs, transform=from_origin(-half, half, 2 * half / n, 2 * half / n), width=n, height=n, resampling=how, nodata=0) as v:
                a = v.read(1).astype(np.float32); out = np.where(out == 0, a, out)
    return out
def run(m):
    s = json.load(open(f'{D}/sel_{m["id"]}.json')); la, lo = s['lat'], s['lon']; t0 = time.time(); tiles = scenes(la, lo, HALFKM) | set(EXTRA.get(m['id'], [])); core = mgrs.MGRS().toMGRS(la, lo, MGRSPrecision=0)
    ym = MONTHS.get(m['id'], [(y, q) for y in (2022, 2023, 2024, 2025, 2026) for q in (2, 3)])
    pre = [p for t in tiles for p in [f'sentinel-s2-l2a-cogs/{int(t[:-3])}/{t[-3]}/{t[-2:]}/{y}/{q}/' for y, q in ym]]
    with ThreadPoolExecutor(16) as ex: fold = [q for r in ex.map(ls, pre) for q in r]; me = [x for x in ex.map(meta, fold) if x]
    days = {}
    for x in me: days.setdefault((x['date'], x['n'][:3]), {})[x['tile']] = x
    cand = sorted((v for v in days.values() if any(core.lstrip('0') == t.lstrip('0') for t in v)), key=lambda v: np.mean([x['cloud'] for x in v.values()]) + 14 * (len(tiles) - len(v)) + .25 * max(x['nodata'] for x in v.values()) - 1000 * (list(v.values())[0]['date'] == PICK.get(m['id'])))[:9]
    def score(v):
        try: c = read(list(v.values()), 'SCL', la, lo, HALFKM, 372, Resampling.nearest)
        except Exception as e: return -9, v
        i = c[160:212, 160:212]; bad = lambda q: np.isin(q, (0, 1, 8, 9, 10)).mean(); return 2 * (1 - bad(i)) + (1 - bad(c)) + .8 * (c == 11).mean() + .8 * (i == 11).mean() + .012 * min(40, list(v.values())[0]['el'] or 0), v
    with ThreadPoolExecutor(7) as ex: rank = sorted(ex.map(score, cand), key=lambda r: -r[0])
    if m['id'] in PICK: rank.sort(key=lambda r: list(r[1].values())[0]['date'] != PICK[m['id']])
    if '--look' in sys.argv: return look(m, rank, la, lo)
    sc, best = rank[0]; it = list(best.values()); jobs = [(b, h, n) for h, n in ((2700, 540), (HALFKM, 2480)) for b in ('B04', 'B03', 'B02')]
    grab = lambda it: (lambda r: [np.stack(r[:3], -1), np.stack(r[3:], -1)])(list(ThreadPoolExecutor(6).map(lambda a: read(it, a[0], la, lo, a[1], a[2]), jobs)))
    r = grab(it); used = [it[0]['date']]
    for _, v in rank[1:4]:                                                  # satellite swaths have edges: fill the gap from the next clear day
        if min((q.min(-1) > 0).mean() for q in r) > .995: break
        f = grab(list(v.values())); used.append(list(v.values())[0]['date'])
        for q, w in zip(r, f):
            hole = q.min(-1) == 0; both = ~hole & (w.min(-1) > 0) & (q.mean(-1) > 6000) & (w.mean(-1) > 6000); k = np.median(q[both] / w[both]) if both.sum() > 500 else 1
            soft = gaussian_filter((~hole).astype(np.float32), 9); a = np.clip(soft * 2 - 1, 0, 1)[..., None]; q[:] = np.where(w.min(-1, keepdims=True) > 0, q * a + w * k * (1 - a), q)
    np.savez(f'{D}/sat_{m["id"]}.npz', inner=np.clip(r[0], 0, 65535).astype(np.uint16), outer=np.clip(r[1], 0, 65535).astype(np.uint16), sun=np.array([it[0]['az'], it[0]['el']], float), date=' + '.join(used))
    print(f'{m["id"]:11s} {" + ".join(used)} score {sc:.2f} sun az {it[0]["az"]:.0f} el {it[0]["el"]:.0f} blank {(r[1].min(-1) == 0).mean():.3f} {time.time()-t0:.0f}s', flush=True)
def look(m, rank, la, lo):
    from PIL import Image
    im = [np.hstack([np.clip(read(list(v.values()), b, la, lo, h, 300) / 10500, 0, 1) ** .6 for h in (2700,) for b in ('B04',)]) for _, v in rank]
    Image.fromarray((np.hstack(im) * 255).astype('u1')).save(f'{D}/look_{m["id"]}.png'); print(m['id'], [list(v.values())[0]['date'] for _, v in rank])
if __name__ == '__main__':
    ms = [m for m in MOUNTAINS if len(sys.argv) < 2 or m['id'] in sys.argv[1:] or sys.argv[1] == '--look']
    with ThreadPoolExecutor(4) as ex: list(ex.map(run, ms))
