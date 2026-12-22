"""Pick the play window and join each named piste's segments into one downhill line. Writes cache/sel_<id>.json"""
import json, re, sys, numpy as np
from geo import *
from mountains import *
def canon(mid,n):
    n=ALIAS.get(mid,{}).get(n,n)
    return re.sub(r'\s*-?\s*\(?(Upper|Lower|Middle|Haut|Bas)\)?$','',n).strip()
def join(segs,dem,ll,tol=45,borrow=()):
    """Longest downhill chain through a list of polylines (metres)."""
    segs=sorted(segs,key=lambda s:-np.hypot(*np.diff(s,axis=0).T).sum())[:16]
    L=[np.hypot(*np.diff(s,axis=0).T).sum()*(3 if len(borrow) else 1) for s in segs]+[np.hypot(*np.diff(s,axis=0).T).sum()*.3 for s in borrow]
    segs=segs+list(borrow); n=len(segs)
    top=[dem.at(*ll(s[0][None])[::-1])[0] for s in segs]
    def ext(i,used):
        b=(L[i],[i])
        for j in range(n):
            if j not in used and top[j]<=top[i]+5 and np.hypot(*(segs[i][-1]-segs[j][0]))<tol:
                l,p=ext(j,used|{j})
                if l+L[i]>b[0]: b=(l+L[i],[i]+p)
        return b
    _,o=max((ext(i,{i}) for i in range(n)),key=lambda r:r[0])
    pts=np.vstack([segs[i] for i in o]); keep=np.r_[True,np.hypot(*np.diff(pts,axis=0).T)>1]
    return pts[keep]
def run(m):
    k=m['osm']; b=BOX[k]; o=json.load(open(f'{D}/osm/osm_{k}.json')); dem=Dem(b[1]-.03,b[0]-.03,b[3]+.03,b[2]+.03,14)
    clat,clon=(b[1]+b[3])/2,(b[0]+b[2])/2; ll=lambda p:(p[:,0]/mlon(clat)+clon,p[:,1]/MLAT+clat)
    g={}; allp=[]
    for r in o['land_use']:
        if r['class'] not in('downhill','skitour'): continue
        nm=r['names'].get('en') or r['name'] or r['tags'].get('piste:name') or ''
        for t,c in wkb_lines(r['wkb']):
            c=np.array(c); q=np.c_[(c[:,0]-clon)*mlon(clat),(c[:,1]-clat)*MLAT]
            if t!='line': allp.append(('poly',q)); continue
            allp.append(('line',q))
            e=dem.at(c[:,1],c[:,0]); q=q[::-1] if e[0]<e[-1] else q
            if nm:
                s=g.setdefault(canon(m['id'],nm),dict(s=[],d=[],t=[])); s['s'].append(q)
                if r['tags'].get('piste:difficulty'): s['d']+= [r['tags']['piste:difficulty']]*max(1,len(q))
                if r['tags'].get('description'): s['t'].append(r['tags']['description'])
    tr={}
    for nm in m['must']+m['want']:
        if nm not in g: print(m['id'],'  no line for',nm); continue
        bo=g[BORROW.get(m['id'],{}).get(nm)]['s'] if nm in BORROW.get(m['id'],{}) else ()
        p=join(g[nm]['s'],dem,ll,75 if len(bo) else 45,bo)
        ex=EXTEND.get(m['id'],{}).get(nm)
        if ex:
            q=join(g[ex]['s'],dem,ll); i=int(np.hypot(*(q-p[-1]).T).argmin()); p=np.vstack([p,q[i+1:]])
        ln=np.hypot(*np.diff(p,axis=0).T).sum(); lo,la=ll(p); e=dem.at(la,lo)
        tr[nm]=dict(p=p,len=ln,drop=float(e[0]-e[-1]),diff=max(set(g[nm]['d']),key=g[nm]['d'].count) if g[nm]['d'] else 'intermediate')
    mu=np.vstack([tr[n]['p'] for n in m['must'] if n in tr]); lo,hi=mu.min(0),mu.max(0); h=SIZE/2-110
    # slide the window to hold as many extra trails as possible while keeping the must-haves
    best=None
    for x in np.linspace(min(hi[0]-h,lo[0]+h),max(hi[0]-h,lo[0]+h),15):
        for y in np.linspace(min(hi[1]-h,lo[1]+h),max(hi[1]-h,lo[1]+h),15):
            c=np.array([x,y]); ins=[n for n in tr if (tr[n]['p']>=c-h).all() and (tr[n]['p']<=c+h).all()]
            s=sum(tr[n]['drop']*(5 if n in m['must'] else 1) for n in ins)
            if best is None or s>best[0]: best=(s,c,ins)
    _,c,ins=best; miss=[n for n in tr if n not in ins]
    ins=[n for n in ins if tr[n]['drop']>90 and tr[n]['len']>330 or n in m['must']]
    ins=[n for n in m['must'] if n in ins]+[n for n in m['want'] if n in ins and n not in m['must']]; ins=ins[:9]
    lon0,lat0=c[0]/mlon(clat)+clon,c[1]/MLAT+clat
    lifts=[]
    for r in o['infrastructure']:
        if r['class'] in('pylon','aerialway_station','aerialway_pylon') : continue
        for t,q in wkb_lines(r['wkb']):
            if t!='line' or not r['name']: continue
            q=np.array(q); q=np.c_[(q[:,0]-clon)*mlon(clat),(q[:,1]-clat)*MLAT]-c
            if np.abs(q).max()<SIZE/2-60: lifts.append(dict(name=r['names'].get('en') or r['name'],kind=r['class'],p=[q[0].tolist(),q[-1].tolist()]))
    json.dump(dict(id=m['id'],lat=lat0,lon=lon0,trails=[dict(name=n,diff=tr[n]['diff'],len=tr[n]['len'],drop=tr[n]['drop'],p=(tr[n]['p']-c).round(1).tolist()) for n in ins],
        lifts=lifts,pistes=[(t,(q-c).round(1).tolist()) for t,q in allp if (np.abs(q-c).max(1)<SIZE/2+200).any()]),open(f'{D}/sel_{m["id"]}.json','w'))
    print(f"{m['id']:11s} {lat0:.4f},{lon0:.4f} lifts {len(lifts)} | "+'; '.join(f"{n} [{tr[n]['diff'][:3]} {tr[n]['len']:.0f}m -{tr[n]['drop']:.0f}]" for n in ins)+(' | MISS '+', '.join(miss) if miss else ''),flush=True)
if __name__=='__main__':
    from multiprocessing import Pool
    ms=[m for m in MOUNTAINS if len(sys.argv)<2 or m['id'] in sys.argv[1:]]
    with Pool(4) as p: p.map(run,ms)
