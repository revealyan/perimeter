# Слежение за релизным прогоном тега (публичный API GitHub, без токена; gh локально нет).
#   python3 scripts/relwatch.py vX.Y.Z [макс_минут=25] [полный_sha]
# Печатает статус прогона, итоги джобов и число файлов релиза; код 1 — прогон не найден за отведённое время.
import json
import sys
import time
import urllib.request

repo = 'revealyan/perimeter'
tag = sys.argv[1]
limit_min = int(sys.argv[2]) if len(sys.argv) > 2 else 25
sha_want = sys.argv[3] if len(sys.argv) > 3 else None


def get(url):
    req = urllib.request.Request(url, headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'perimeter-release-watch'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


t0 = time.time()
run = None
while time.time() - t0 < limit_min * 60:
    try:
        runs = get(f'https://api.github.com/repos/{repo}/actions/runs?per_page=15')['workflow_runs']
        run = next((r for r in runs if r.get('head_branch') == tag and r.get('name') == 'release'
                    and (sha_want is None or r.get('head_sha') == sha_want)), None)
    except Exception as e:  # сеть/лимит API — не повод падать
        print('api:', str(e)[:120], flush=True)
        run = None
    if run and run['status'] == 'completed':
        break
    print(f"… {run['status'] if run else 'прогона ещё нет'} · {int((time.time() - t0) / 60)} мин", flush=True)
    time.sleep(45)

if not run:
    print('RUN none')
    sys.exit(1)
print(f"run: {tag} {run['status']} {run['conclusion']} {run['id']}", flush=True)
try:
    for j in get(f'https://api.github.com/repos/{repo}/actions/runs/{run["id"]}/jobs?per_page=50')['jobs']:
        print(f"JOB {j['name']} {j['conclusion']}", flush=True)
except Exception as e:
    print('jobs api:', str(e)[:120], flush=True)
try:
    rel = get(f'https://api.github.com/repos/{repo}/releases/tags/{tag}')
    print(f"REL {tag} {len(rel.get('assets', []))} файлов", flush=True)
except Exception as e:
    print('REL нет:', str(e)[:80], flush=True)
