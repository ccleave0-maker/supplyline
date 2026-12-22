import math, os, io, numpy as np, requests
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
D=os.environ.get('SEND_CACHE','/tmp/summit-send-cache'); T=D+'/tiles'; os.makedirs(T,exist_ok=True)
S=requests.Session()
def tile(z,x,y):
    p=f'{T}/{z}_{x}_{y}.png'
    if not os.path.exists(p):
        for i in range(4):
            r=S.get(f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',timeout=20)
            if r.ok: break
        r.raise_for_status(); open(p+'.t','wb').write(r.content); os.replace(p+'.t',p)
    a=np.asarray(Image.open(p).convert('RGB')).astype(np.float32)
    return a[...,0]*256+a[...,1]+a[...,2]/256-32768
def px(lat,lon,z):
    n=256*2**z; s=math.sin(math.radians(lat))
    return (lon+180)/360*n, (0.5-math.log((1+s)/(1-s))/(4*math.pi))*n
class Dem:
    def __init__(s,lat0,lon0,lat1,lon1,z):
        s.z=z; x0,y1=px(lat0,lon0,z); x1,y0=px(lat1,lon1,z)
        s.tx0,s.ty0=int(x0//256),int(y0//256); tx1,ty1=int(x1//256),int(y1//256)
        c=[(x,y) for y in range(s.ty0,ty1+1) for x in range(s.tx0,tx1+1)]
        with ThreadPoolExecutor(24) as ex: ts=list(ex.map(lambda q:tile(z,*q),c))
        w=tx1-s.tx0+1; s.a=np.vstack([np.hstack(ts[i*w:(i+1)*w]) for i in range(ty1-s.ty0+1)])
    def at(s,lat,lon):
        lat=np.asarray(lat,float); lon=np.asarray(lon,float); n=256*2**s.z
        sn=np.sin(np.radians(lat)); X=(lon+180)/360*n-s.tx0*256-.5; Y=(.5-np.log((1+sn)/(1-sn))/(4*np.pi))*n-s.ty0*256-.5
        from scipy.ndimage import map_coordinates
        return map_coordinates(s.a,[Y,X],order=1,mode='nearest')
MLAT=111132.0
def mlon(lat): return 111320.0*math.cos(math.radians(lat))
def wkb_lines(h):
    import struct
    b=bytes.fromhex(h)
    def rd(o):
        e='<' if b[o]==1 else '>'; t=struct.unpack(e+'I',b[o+1:o+5])[0]&0xff; o+=5
        n=struct.unpack(e+'I',b[o:o+4])[0] if t!=1 else 0
        if t==1: return ('pt',[struct.unpack(e+'2d',b[o:o+16])]),o+16
        o+=4
        if t==2: return ('line',[struct.unpack(e+'2d',b[o+16*i:o+16*i+16]) for i in range(n)]),o+16*n
        if t==3:
            r=[]
            for _ in range(n):
                m=struct.unpack(e+'I',b[o:o+4])[0]; o+=4; r.append([struct.unpack(e+'2d',b[o+16*i:o+16*i+16]) for i in range(m)]); o+=16*m
            return ('poly',r[0]),o
        r=[]
        for _ in range(n):
            g,o=rd(o); r.append(g)
        return ('multi',r),o
    g,_=rd(0)
    return g[1] if g[0]=='multi' else [g]
