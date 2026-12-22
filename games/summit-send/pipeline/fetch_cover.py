"""Real forest and glacier cover (Overture land_cover / OSM land) for every mountain window -> cache/cover_<id>.json"""
import json, time, pyarrow.fs as fs, pyarrow.dataset as ds, pyarrow.compute as pc
from concurrent.futures import ThreadPoolExecutor
from geo import *; from mountains import *
s3=fs.S3FileSystem(anonymous=True,region='us-west-2')
def one(a):
    m,t=a; s=json.load(open(f'{D}/sel_{m["id"]}.json')); dy=2700/MLAT; dx=2700/mlon(s['lat']); f=pc.field
    x0,x1,y0,y1=s['lon']-dx,s['lon']+dx,s['lat']-dy,s['lat']+dy
    d=ds.dataset(f'overturemaps-us-west-2/release/{OVERTURE_RELEASE}/theme=base/type={t}/',filesystem=s3,format='parquet')
    q=(f('bbox','xmin')<x1)&(f('bbox','xmax')>x0)&(f('bbox','ymin')<y1)&(f('bbox','ymax')>y0)
    q=q&(f('subtype').isin(['forest','snow','barren','shrub'] if t=='land_cover' else ['forest','glacier','rock']))
    tb=d.to_table(columns=['subtype','geometry']+(['cartography'] if t=='land_cover' else []),filter=q).to_pylist()
    return m['id'],t,[(r['subtype'],r['geometry'].hex()) for r in tb if len(r['geometry'])<4e6]
if __name__=="__main__":
  import sys
  MOUNTAINS=[m for m in MOUNTAINS if len(sys.argv)<2 or m["id"] in sys.argv[1:]]
t0=time.time(); R={}
with ThreadPoolExecutor(10) as ex:
    for i,t,r in ex.map(one,[(m,t) for m in MOUNTAINS for t in('land_cover','land')]): R.setdefault(i,{})[t]=r; print(i,t,len(r),round(time.time()-t0),flush=True)
for i,r in R.items(): json.dump(r,open(f'{D}/cover_{i}.json','w'))
