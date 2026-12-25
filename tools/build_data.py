#!/usr/bin/env python3
"""Refresh the tracker's data files: data/satellites.csv, data/launches.json, data/meta.json.

  python3 build_data.py <site folder> [--cache <folder of already downloaded files>]

Sources (all public): CelesTrak (Starlink supplemental elements fitted to SpaceX's own
ephemerides, plus general elements for rockets, Dragons and the ISS), Launch Library 2 by
The Space Devs, and Jonathan McDowell's GCAT (Starlink hardware generation).
On a refresh only the newest launches are fetched; older ones stay in launches.json.
Please keep to one run every few hours: CelesTrak and Launch Library rate-limit downloads.
"""
import csv, io, json, os, re, sys, time, urllib.request, datetime as dt

site = sys.argv[1]
cache = sys.argv[sys.argv.index('--cache') + 1] if '--cache' in sys.argv else None
CT = 'https://celestrak.org/NORAD/elements/'
LL = 'https://ll.thespacedevs.com/2.3.0/'

def get(name, url, optional=False):
    if cache and os.path.exists(os.path.join(cache, name)):
        return open(os.path.join(cache, name), encoding='utf8').read()
    for wait in (3, 8, 0):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'orbit-tracker-refresh/1.0'})
            return urllib.request.urlopen(req, timeout=100).read().decode('utf8')
        except Exception as e:
            err = e
            if not wait: break
            time.sleep(wait)
    if optional:
        print('skipped', name, err); return None
    raise SystemExit(f'{name}: {err}')

rows = lambda text: list(csv.DictReader(io.StringIO(text)))
path = lambda f: os.path.join(site, 'data', f)

# ---- launches ---------------------------------------------------------------
old = json.load(open(path('launches.json'), encoding='utf8')) if os.path.exists(path('launches.json')) else []
raw = []
if cache and os.path.exists(os.path.join(cache, 'll_0.json')):
    for o in range(0, 800, 100): raw += json.loads(get(f'll_{o}.json', ''))['results']
else:
    raw += json.loads(get('prev.json', LL + 'launches/previous/?lsp__name=SpaceX&limit=50&mode=detailed'))['results']
upcoming = json.loads(get('up.json', LL + 'launches/upcoming/?lsp__name=SpaceX&limit=25&mode=detailed'))['results']

def rank(v):
    p, u = v.get('publisher') or '', v['url']
    if p in ('SpaceX', 'X') or 'x.com/SpaceX' in u or 'spacex.com' in u: return 0
    return {'NASA': 1, 'Spaceflight Now': 2, 'NASASpaceflight': 3, 'The Space Devs': 4}.get(p, 5)

def slim(x, future):
    m = x.get('mission') or {}
    r = {'id': x['id'], 'd': x.get('launch_designator') or '', 't': x['net'], 'v': x['rocket']['configuration']['name'],
         'n': x['name'].split(' | ', 1)[-1], 's': x['status']['abbrev'], 'o': (m.get('orbit') or {}).get('name') or '',
         'pad': x['pad']['name'], 'loc': x['pad']['location']['name'],
         'la': round(float(x['pad']['latitude']), 4), 'lo': round(float(x['pad']['longitude']), 4)}
    vids = [v for v in sorted(x.get('vid_urls') or [], key=rank) if v['url'].startswith('https://')]
    pick, seen = [], set()
    for v in vids:
        name = {'X': 'SpaceX on X'}.get(v.get('publisher'), v.get('publisher') or v.get('source') or 'Watch')
        if name == 'SpaceX' and 'x.com' in v['url']: name = 'SpaceX on X'
        if name in seen: continue
        seen.add(name); pick.append([name, v['url']])
    r['w'] = pick[:4 if future else 3]
    if x.get('webcast_live'): r['live'] = 1
    st = [s for s in x['rocket'].get('launcher_stage') or []]
    b = []
    for s in st:
        L = s.get('landing') or {}; sn = (s.get('launcher') or {}).get('serial_number') or ''
        if re.match(r'^(B\d+|Booster \d+)', sn):
            loc = (L.get('landing_location') or {}).get('name') or ''
            b.append([sn, s.get('launcher_flight_number') or 0, {True: 1, False: 0}.get(L.get('success'), -1) if L.get('attempt') else -2, loc])
    if b: r['b'] = b
    crew = [c['astronaut']['name'] for s in x['rocket'].get('spacecraft_stage') or [] for c in s.get('launch_crew') or []]
    if crew: r['crew'] = crew
    if future:
        r['p'] = (x.get('net_precision') or {}).get('abbrev') or ''
        r['m'] = (m.get('description') or '').replace('\r', '').split('\n')[0][:320]
        if x.get('window_end') and x['window_end'] != x['net']: r['we'] = x['window_end']
    return r

past = {x['id']: x for x in old if x.get('past')}
for x in raw:
    r = slim(x, False); r['past'] = 1; past[x['id']] = r
past = sorted(past.values(), key=lambda r: r['t'], reverse=True)
nxt = [slim(x, True) for x in upcoming]
dump = lambda a: '[\n' + ',\n'.join(json.dumps(x, separators=(',', ':'), ensure_ascii=False) for x in a) + '\n]\n'

# ---- satellites -------------------------------------------------------------
gen = {}
if os.path.exists(path('satellites.csv')):
    for r in csv.DictReader(open(path('satellites.csv'), encoding='utf8')):
        if r['gen']: gen[r['intl']] = r['gen']
gcat = get('gcat.tsv', 'https://planet4589.org/space/gcat/tsv/cat/satcat.tsv', True) if (cache or not gen) else None
if gcat:
    for l in gcat.split('\n'):
        f = [c.strip() for c in l.split('\t')]
        if len(f) > 20 and f[17].startswith('Starlink'):
            mass = int(re.sub(r'\D', '', f[19]) or 0)
            gen[f[3].replace(' ', '')] = {'Starlink V2M': 'v2m', 'Starlink V2MO': 'v2o', 'Starlink V2MD': 'v2d', 'Starlink V3': 'v3'}.get(f[17], 'v1' if mass <= 262 else 'v15')

byd = {r['d']: r for r in past if r['d']}
def generation(name, intl):
    if '[DTC]' in name: return 'v2d'
    if intl in gen: return gen[intl]
    r = byd.get(intl[:8])
    if r and r['v'].startswith('Starship'): return 'v3'
    return 'v2o' if intl[:4] >= '2025' else 'v2m'

out = []
def add(r, kind, g='', name=None):
    out.append([r['NORAD_CAT_ID'], kind, name or r['OBJECT_NAME'], r['OBJECT_ID'], r['EPOCH'][:23], r['MEAN_MOTION'], r['ECCENTRICITY'],
                r['INCLINATION'], r['RA_OF_ASC_NODE'], r['ARG_OF_PERICENTER'], r['MEAN_ANOMALY'], r['BSTAR'], g])

for r in rows(get('sup.csv', CT + 'supplemental/sup-gp.php?FILE=starlink&FORMAT=csv')):
    n = r['OBJECT_NAME']
    if not re.match(r'STARLINK-\d+', n): continue
    add(r, 'S', generation(n, r['OBJECT_ID']), re.match(r'STARLINK-(\d+)', n)[1])
starlinks = len(out)
if starlinks < 5000: raise SystemExit(f'only {starlinks} Starlinks returned: keeping the old data')
for r in rows(get('falcon.csv', CT + 'gp.php?NAME=FALCON&FORMAT=csv')):
    m = re.match(r'FALCON (1|9|HEAVY) (R/B|DEB)', r['OBJECT_NAME'])
    if m: add(r, 'R' if m[2] == 'R/B' else 'D', '', f"Falcon {m[1].title()} {'upper stage' if m[2] == 'R/B' else 'fragment'}")
iss = rows(get('iss.csv', CT + 'gp.php?CATNR=25544&FORMAT=csv'))
for r in iss: add(r, 'I', '', 'International Space Station')

# Dragons in orbit, and what is docked at the station
sat = [r for r in rows(get('satcat.csv', 'https://celestrak.org/pub/satcat.csv')) if re.match(r'(CREW DRAGON|CARGO DRAGON|DRAGON|STARSHIP)\b', r['OBJECT_NAME'])
       and r['OBJECT_TYPE'] == 'PAY' and not r['DECAY_DATE']]
station = json.loads(get('iss_station.json', LL + 'space_stations/4/?mode=detailed', True) or '{}')
docked = []
for d in station.get('docking_location') or []:
    c = d.get('currently_docked')
    if c:
        s = (c.get('flight_vehicle_chaser') or {}).get('spacecraft') or {}
        docked.append([s.get('name') or '', d['name'], (c.get('docking') or '')[:10]])
for s in sat:
    t = get('dragon.csv', CT + f"gp.php?CATNR={s['NORAD_CAT_ID']}&FORMAT=csv", True)
    r = next((q for q in rows(t or '') if q.get('NORAD_CAT_ID') == s['NORAD_CAT_ID']), None)
    if not r and iss: r = dict(iss[0], NORAD_CAT_ID=s['NORAD_CAT_ID'], OBJECT_ID=s['OBJECT_ID'])
    if r:
        nice = s['OBJECT_NAME'].title(); L = byd.get(s['OBJECT_ID'][:8])
        ship = next((d[0] for d in docked if L and 'Dragon' in d[0]), '')
        add(r, 'C', '', ship or nice)

os.makedirs(path(''), exist_ok=True)
open(path('launches.json'), 'w', encoding='utf8').write(dump(nxt + past))
with open(path('satellites.csv'), 'w', newline='', encoding='utf8') as h:
    w = csv.writer(h, lineterminator='\n')
    w.writerow('id,kind,name,intl,epoch,mm,ecc,inc,raan,argp,ma,bstar,gen'.split(',')); w.writerows(out)
json.dump({'built': dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'starlinks': starlinks,
           'launchesTotal': len(past), 'docked': docked}, open(path('meta.json'), 'w', encoding='utf8'), ensure_ascii=False, indent=1)
print('satellites', len(out), 'launches', len(past), '+', len(nxt), 'docked', docked)
