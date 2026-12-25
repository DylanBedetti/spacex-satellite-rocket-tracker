"""Rebuild the files that rarely change: img/*.jpg, img/tiles, stars, constellations, borders, cities, declination.

  python3 build_static.py <folder of downloaded sources> <site folder>

Needs numpy, Pillow and pygeomag, and about 4 GB of memory. Sources:
  day21k.jpg       NASA Blue Marble, December, topography and bathymetry, 21600x10800 (world.topo.bathy.200412.3x21600x10800.jpg)
  night13k.jpg     NASA Black Marble 2016, 13500x6750 (BlackMarble_2016_3km.jpg)
  clouds.png       three-globe example/clouds/clouds.png
  countries10m.json, land10m.json   world-atlas countries-10m and land-10m
  stars6, starnames, conlines, conl .json   d3-celestial
  cities.zip       GeoNames cities15000
For orbits and launches, use build_data.py instead.
"""
import json,math,csv,zipfile,io,os,sys
from concurrent.futures import ThreadPoolExecutor
from PIL import Image, ImageFilter
import numpy as np
Image.MAX_IMAGE_PIXELS=None
P=os.path.join(sys.argv[1],''); O=os.path.join(sys.argv[2],'')
os.makedirs(O+'img/tiles',exist_ok=True)
def topo(name):
    t=json.load(open(P+name)); s,tr=t['transform']['scale'],t['transform']['translate']; arcs=[]
    for a in t['arcs']:
        x=y=0; o=[]
        for dx,dy in a: x+=dx;y+=dy; o.append((x*s[0]+tr[0],y*s[1]+tr[1]))
        arcs.append(o)
    return t,arcs

# ---- water mask, drawn from the coastline -----------------------------------
W,H=21600,10800
t,arcs=topo('land10m.json'); cross=[] # even-odd fill: each coast segment flips everything to its right (Pillow's polygon fill misses rows here)
for g in t['objects']['land']['geometries']:
    for poly in (g['arcs'] if g['type']=='MultiPolygon' else [g['arcs']]):
        for r in poly:
            q=np.array([v for k in r for v in (arcs[k] if k>=0 else arcs[~k][::-1])]); q=np.vstack([q,q[:1]]); turn=np.cumsum(np.r_[0,-np.round(np.diff(q[:,0])/360)])*360; q[:,0]+=turn # follow the coast across 180 degrees
            if turn[-1]: q=np.vstack([q,[q[-1,0],-90],[q[0,0],-90],q[:1]]) # Antarctica goes all the way round, so close it at the pole
            X=(q[:,0]+180)/360*W; Y=(90-q[:,1])/180*H-.5
            lo=np.ceil(np.minimum(Y[:-1],Y[1:])).astype(int); n=np.ceil(np.maximum(Y[:-1],Y[1:])).astype(int)-lo; i=np.repeat(np.arange(len(n)),n)
            row=lo[i]+np.arange(len(i))-np.repeat(np.cumsum(n)-n,n); cross.append(np.stack([row,np.ceil(X[i]+(row-Y[i])/(Y[i+1]-Y[i])*(X[i+1]-X[i])-.5).astype(int)]))
row,col=np.concatenate([np.concatenate(cross,1)+np.array([[0],[k]]) for k in (-W,0,W)],1); ok=(row>=0)&(row<H)&(col<W); land=np.zeros((H,W),np.uint8); np.add.at(land,(row[ok],np.maximum(col[ok],0)),1)
np.bitwise_xor.accumulate(land&1,axis=1,out=land); mask=Image.fromarray((1-land)*255)
mask=mask.filter(ImageFilter.GaussianBlur(1.1))

# ---- whole-Earth textures ---------------------------------------------------
day=Image.open(P+'day21k.jpg').convert('RGB'); city=Image.open(P+'night13k.jpg').convert('RGB')
def lights(im): # city light only: warm bright pixels less the moonlit blue ground, on a log scale so big cities keep their shape
    a=np.asarray(im).astype(np.float32); l=np.clip(a[...,0]*.6+a[...,1]*.4-np.minimum(a[...,2],70)*.35-14,0,None)
    sea=np.asarray(mask.resize(im.size,Image.BILINEAR)).astype(np.float32)/255; k=np.clip((l-14)/26,0,1); l*=1-sea*(1-k*k*(3-2*k)) # open sea: keep ships and gas flares, drop sensor noise
    return Image.fromarray((255*(1-np.exp(-l/95))).astype(np.uint8))
night=lights(city)
day.resize((4096,2048),Image.LANCZOS).save(O+'img/earth-day-4k.jpg',quality=82,optimize=True,progressive=True)
day.resize((1024,512),Image.LANCZOS).save(O+'img/earth-day-1k.jpg',quality=78,optimize=True)
c=Image.open(P+'clouds.png'); ca=c.convert('RGBA').split()[3]
if np.asarray(ca).min()==255: ca=c.convert('L')
aux=Image.merge('RGB',(night.resize((4096,2048),Image.LANCZOS),ca.resize((4096,2048),Image.LANCZOS),mask.resize((4096,2048),Image.LANCZOS)))
aux.save(O+'img/earth-aux-4k.jpg',quality=66,subsampling=0,optimize=True,progressive=True)
aux.resize((1024,512),Image.LANCZOS).save(O+'img/earth-aux-1k.jpg',quality=78,subsampling=0,optimize=True)

# ---- close-up tiles: 20 across, 10 down, each with a 2-pixel border so neighbours blend -------
NX,NY,B=20,10,2; nights=[]
def grade(a,m): # the same water colour as the globe shader's grade()
    k=a@np.array([.25,.45,.30],np.float32); w=(a*.62+k[...,None]*.38)*np.array([.50,.78,.92],np.float32)
    w=w/(1+.55*k[...,None])+np.array([0,.010,.024],np.float32); return a+(w-a)*m[...,None]
def cut(im,x,y,n): # wraps round at 180 degrees and repeats the edge row at the poles
    w,h=im.size; o=Image.new(im.mode,(n+2*B,n+2*B)); X=x*n-B; Y=y*n-B
    for sx in ([X] if 0<=X and X+n+2*B<=w else [X,X+w] if X<0 else [X,X-w]): o.paste(im.crop((max(sx,0),max(Y,0),min(sx+n+2*B,w),min(Y+n+2*B,h))),(max(-sx,0),max(-Y,0)))
    a=np.asarray(o).copy()
    if Y<0: a[:B]=a[B]
    if Y+n+2*B>h: a[-B:]=a[-B-1]
    return a
def webp(a,q): f=io.BytesIO(); Image.fromarray(a).convert('RGB').save(f,'WEBP',quality=q,method=5); return f.getvalue()
def pack(xy): # 2x2 tiles, day and night, in one file: header length (uint32 LE), JSON header {name: [offset, size]}, then the images
    head={}; body=b''; lit=[]
    for y in range(xy[1],xy[1]+2):
        for x in range(xy[0],xy[0]+2):
            a=cut(day,x,y,W//NX).astype(np.float32)/255; m=cut(mask,x,y,W//NX).astype(np.float32)/255; n=cut(night,x,y,night.width//NX)
            for k,v in (('d',webp((np.clip(grade(a,m),0,1)*255+.5).astype(np.uint8),80)),('n',webp(n,78) if n.max()>24 else None)):
                if v: head[f'{k}{x}-{y}']=[len(body),len(v)]; body+=v
            if n.max()>24: lit.append(x+y*NX)
    h=json.dumps(head).encode(); open(f'{O}img/tiles/{xy[0]//2}-{xy[1]//2}.bin','wb').write(len(h).to_bytes(4,'little')+h+body); return lit
with ThreadPoolExecutor(4) as ex: nights=sorted(sum(ex.map(pack,[(x,y) for y in range(0,NY,2) for x in range(0,NX,2)]),[]))
json.dump({'nx':NX,'ny':NY,'border':B,'day':W//NX,'night':night.width//NX,'lit':nights},open(O+'data/tiles.json','w'),separators=(',',':'))
print('tiles',NX*NY,'day',len(nights),'night')

# ---- sky and places ---------------------------------------------------------
# stars, precessed J2000 -> 2027.0
T=0.27; z=math.radians
ze=z((2306.2181*T+0.30188*T*T)/3600); zz=z((2306.2181*T+1.09468*T*T)/3600); th=z((2004.3109*T-0.42665*T*T)/3600)
def prec(ra,de):
    a,d=z(ra),z(de)
    A=math.cos(d)*math.sin(a+ze); B=math.cos(th)*math.cos(d)*math.cos(a+ze)-math.sin(th)*math.sin(d); C=math.sin(th)*math.cos(d)*math.cos(a+ze)+math.cos(th)*math.sin(d)
    return round(math.degrees(math.atan2(A,B)+zz)%360,2),round(math.degrees(math.asin(C)),2)
nm=json.load(open(P+'starnames.json')); st=[]
for f in json.load(open(P+'stars6.json'))['features']:
    m=f['properties']['mag']; 
    if m>5.6: continue
    ra,de=prec(*f['geometry']['coordinates']); name=nm.get(str(f['id']),{}).get('name','') if m<2.6 else ''
    try: bv=float(f['properties']['bv'])
    except: bv=0.5
    r=[ra,de,round(m,1),round(bv,1)]
    if name: r.append(name)
    st.append(r)
st.sort(key=lambda r:r[2]); print('stars',len(st),st[:4])
lines=[]
for f in json.load(open(P+'conlines.json'))['features']:
    for l in f['geometry']['coordinates']: lines.append([v for p in l for v in prec(*p)])
names=[]
for f in json.load(open(P+'conl.json'))['features']:
    ra,de=prec(*f['geometry']['coordinates'][:2]); names.append([f['properties']['name'],ra,de,int(f['properties'].get('rank',3))])
print(names[:3],len(lines))
j=lambda a:'[\n'+',\n'.join(json.dumps(x,separators=(',',':'),ensure_ascii=False) for x in a)+'\n]'
open(O+'data/stars.json','w').write(j(st)); open(O+'data/constellations.json','w').write(j(lines)); open(O+'data/constellation-names.json','w').write(j(names))
# borders and coastlines
t,raw=topo('countries10m.json')
def dp(p,e):
    if len(p)<3: return p
    a,b=np.array(p[0]),np.array(p[-1]); q=np.array(p); d=b-a; L=np.hypot(*d)
    r=np.abs(d[0]*(q[:,1]-a[1])-d[1]*(q[:,0]-a[0]))/L if L>1e-9 else np.hypot(q[:,0]-a[0],q[:,1]-a[1])
    i=int(r.argmax())
    return [p[0],p[-1]] if r[i]<e else dp(p[:i+1],e)[:-1]+dp(p[i:],e)
arcs=[]
for o in raw:
    ext=max(max(q[0] for q in o)-min(q[0] for q in o),max(q[1] for q in o)-min(q[1] for q in o))
    if ext<0.25: continue
    o=[(round(x*200),round(y*200)) for x,y in dp(o,0.022)]; arcs.append([*o[0],*(v for a,b in zip(o,o[1:]) for v in (b[0]-a[0],b[1]-a[1]))]) # steps of 1/200 degree from the first point
open(O+'data/borders.json','w').write(j(arcs)); print('arcs',len(arcs),sum(len(a)//2 for a in arcs))
# cities
zf=zipfile.ZipFile(P+'cities.zip'); rows=[]
cn={}
for l in io.TextIOWrapper(zf.open('cities15000.txt'),'utf8'):
    f=l.rstrip('\n').split('\t'); pop=int(f[14]); 
    if pop>=90000 or f[7]=='PPLC' or (f[8] in('AU','NZ','CA','IE','NO','FI','IS') and pop>=20000) or (f[8] in ('US','GB') and pop>=50000): rows.append((f[2] or f[1],f[1],f[8],f[10],f[4],f[5],pop,f[17]))
rows.sort(key=lambda r:-r[6]); print('cities',len(rows))
with open(O+'data/cities.csv','w',newline='') as h:
    k=csv.writer(h,lineterminator='\n'); k.writerow('name,country,region,lat,lon,pop,tz'.split(','))
    for r in rows: k.writerow([r[1],r[2],r[3] if r[2] in('US','CA','AU') else '',round(float(r[4]),2),round(float(r[5]),2),r[6],r[7]])
# magnetic declination grid WMM2025
from pygeomag import GeoMag
g=GeoMag(coefficients_file='wmm/WMM_2025.COF')
grid=[[round(g.calculate(glat=la,glon=lo,alt=0,time=2027.0).d,1) for lo in range(-180,181,10)] for la in range(-80,81,10)]
open(O+'data/declination.json','w').write(j(grid)); print('decl',grid[8][:5])
