"""Rebuild the files that rarely change: img/*.jpg, stars, constellations, borders, cities, declination.

  python3 build_static.py <folder of downloaded sources> <site folder>

Needs numpy, Pillow and pygeomag. Sources: NASA Blue Marble and Black Marble (day2.jpg, night2.jpg),
cloud and water maps from the three-globe package (clouds.png, water.png), d3-celestial (stars6, starnames,
conlines, conl .json), world-atlas (countries50m.json) and GeoNames cities15000 (cities.zip).
For orbits and launches, use build_data.py instead.
"""
import json,math,csv,zipfile,io,os,sys
from PIL import Image, ImageChops, ImageFilter
import numpy as np
Image.MAX_IMAGE_PIXELS=None
P=os.path.join(sys.argv[1],''); O=os.path.join(sys.argv[2],'')
# textures
day=Image.open(P+'day2.jpg').convert('RGB')
day.resize((4096,2048),Image.LANCZOS).save(O+'img/earth-day-4k.jpg',quality=80,optimize=True,progressive=True)
day.resize((1024,512),Image.LANCZOS).save(O+'img/earth-day-1k.jpg',quality=78,optimize=True)
n=Image.open(P+'night2.jpg').convert('RGB')
na=np.asarray(n.resize((4096,2048),Image.LANCZOS)).astype(float)
# keep city light only: warm bright pixels, subtract the moonlit blue ground
lum=np.clip((na[...,0]*0.6+na[...,1]*0.4)-na[...,2]*0.35-14,0,None)*1.75
night=Image.fromarray(np.clip(lum,0,255).astype('uint8'))
c=Image.open(P+'clouds.png'); print('clouds',c.mode,c.size)
ca=c.convert('RGBA').split()[3] if c.mode in('RGBA','LA','P') else c.convert('L')
if np.asarray(ca).min()==255: ca=c.convert('L')
cloud=ca.resize((4096,2048),Image.LANCZOS)
w=Image.open(P+'water.png').convert('L').resize((4096,2048),Image.LANCZOS)
aux=Image.merge('RGB',(night,cloud,w))
aux.save(O+'img/earth-aux-4k.jpg',quality=60,subsampling=0,optimize=True,progressive=True)
aux.resize((1024,512),Image.LANCZOS).save(O+'img/earth-aux-1k.jpg',quality=78,subsampling=0,optimize=True)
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
# borders
t=json.load(open(P+'countries50m.json')); s,tr=t['transform']['scale'],t['transform']['translate']
def dp(p,e):
    if len(p)<3: return p
    a,b=np.array(p[0]),np.array(p[-1]); q=np.array(p); d=b-a; L=np.hypot(*d)
    r=np.abs(d[0]*(q[:,1]-a[1])-d[1]*(q[:,0]-a[0]))/L if L>1e-9 else np.hypot(q[:,0]-a[0],q[:,1]-a[1])
    i=int(r.argmax())
    return p if False else ([p[0],p[-1]] if r[i]<e else dp(p[:i+1],e)[:-1]+dp(p[i:],e))
arcs=[]
for a in t['arcs']:
    x=y=0; o=[]
    for dx,dy in a: x+=dx;y+=dy; o.append((x*s[0]+tr[0],y*s[1]+tr[1]))
    ext=max(max(q[0] for q in o)-min(q[0] for q in o),max(q[1] for q in o)-min(q[1] for q in o))
    if ext<0.5: continue
    o=dp(o,0.06); arcs.append([round(v,2) for q in o for v in q])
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
