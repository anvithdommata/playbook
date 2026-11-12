import argparse,csv,json,hashlib
from pathlib import Path
parser=argparse.ArgumentParser(description='Read an existing NFL Predictions issue without running or changing its model.')
parser.add_argument('--source',type=Path,required=True)
a=parser.parse_args();source=a.source.resolve()
def rows(name):return list(csv.DictReader((source/name).open(encoding='utf-8-sig')))
refs={(r['game_id'],r['player_id'],r['position']):r for r in rows('alerts/reference_details.csv') if r['provider']=='Sleeper'}
players=[]
for r in rows('rankings.csv'):
 ref=refs.get((r['game_id'],r['player_id'],r['position']));points=r['availability_adjusted_points'] or r['expected_points']
 if not points:continue
 players.append(dict(id=r['player_id'],name=r['player_display_name'],position=r['position'],team=r['team'],season=int(r['season']),week=int(r['week']),playbook=round(float(points),3),sleeper=round(float(ref['points']),3) if ref and ref['points'] else None,designation=r['injury_designation'],pointsBasis=r['points_basis'],sleeperScoring=ref['scoring_status'] if ref else None,sourceTime=ref['observed_utc'] if ref else None))
report=json.loads((source/'report.json').read_text());horizons={(p['season'],p['week']) for p in players}
if len(horizons)!=1:raise ValueError('Exactly one season/week is required')
season,week=next(iter(horizons))
out=dict(status=report['status'],issuedAt=report['issued_utc'],season=season,week=week,note='Archived experimental board. Sleeper values use component scoring approximation; missing values remain unavailable. Not current-week live data.',sourceHash=hashlib.sha256((source/'rankings.csv').read_bytes()).hexdigest(),players=players)
folder=Path(__file__).resolve().parents[1]/'data';folder.mkdir(exist_ok=True)
temp=folder/'projection-snapshot.tmp';temp.write_text(json.dumps(out,indent=2),encoding='utf-8');temp.replace(folder/'projection-snapshot.json')
print('Local snapshot updated:',len(players),'players. Model source files unchanged.')
