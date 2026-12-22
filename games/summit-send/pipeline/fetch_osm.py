# Pull downhill pistes + aerialways for each candidate resort from Overture (OpenStreetMap-derived).
import pyarrow.fs as fs, pyarrow.dataset as ds, pyarrow.compute as pc, json, sys, time, collections
from concurrent.futures import ThreadPoolExecutor
from functools import reduce
from geo import D
from mountains import MOUNTAINS
import os; os.makedirs(D+'/osm',exist_ok=True)
REL='overturemaps-us-west-2/release/2026-12-16.0/theme=base/type=%s/'
C={ # rough search boxes: name: (lon0,lat0,lon1,lat1)
'whistler':(-123.02,50.02,-122.84,50.13),'zermatt':(7.66,45.93,7.85,46.05),'chamonix':(6.80,45.84,7.02,46.03),
'niseko':(140.62,42.82,140.74,42.90),'jackson':(-110.90,43.56,-110.80,43.62),'vail':(-106.42,39.57,-106.28,39.66),
'verbier':(7.18,46.04,7.36,46.14),'valthorens':(6.53,45.26,6.64,45.36),'kitzbuehel':(12.33,47.40,12.45,47.47),
'stanton':(10.20,47.10,10.32,47.18),'aspen':(-106.99,39.14,-106.90,39.23),'courchevel':(6.60,45.36,6.70,45.44),
'deervalley':(-111.52,40.59,-111.43,40.66),'lakelouise':(-116.18,51.42,-116.05,51.49),'cortina':(12.05,46.50,12.20,46.58),'revelstoke':(-118.18,50.92,-118.05,51.00)}
C={k:v for k,v in C.items() if k in {m['osm'] for m in MOUNTAINS}}
s3=fs.S3FileSystem(anonymous=True,region='us-west-2')
def boxf(b): 
    return (pc.field('bbox','xmin')>b[0])&(pc.field('bbox','xmax')<b[2])&(pc.field('bbox','ymin')>b[1])&(pc.field('bbox','ymax')<b[3])
sets={t:ds.dataset(REL%t,filesystem=s3,format='parquet') for t in('land_use','infrastructure')}
def one(k):
    b=C[k]; out={}
    for t,sub in(('land_use','winter_sports'),('infrastructure','aerialway')):
        tb=sets[t].to_table(columns=['names','subtype','class','source_tags','geometry'],filter=boxf(b)&(pc.field('subtype')==sub))
        out[t]=[{'name':(r['names'] or {}).get('primary'),'names':dict((r['names'] or {}).get('common') or []),'class':r['class'],'tags':dict(r['source_tags'] or []),'wkb':r['geometry'].hex()} for r in tb.to_pylist()]
    json.dump(out,open(f'{D}/osm/osm_{k}.json','w'))
    d=[x for x in out['land_use'] if x['class']=='downhill']
    return k,len(d),len({x['name'] for x in d if x['name']}),collections.Counter(x['tags'].get('piste:difficulty') for x in d).most_common(6),len(out['infrastructure'])
t=time.time()
with ThreadPoolExecutor(8) as ex:
    for r in ex.map(one,C): print(r,round(time.time()-t,1),flush=True)
