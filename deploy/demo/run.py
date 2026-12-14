#!/usr/bin/env python3
"""
Proves the deploy on real containers and a real Caddy: python3 deploy/demo/run.py
Traffic runs the whole time; every request that is not from a broken candidate must succeed.
"""
import collections, json, os, shutil, signal, subprocess, sys, tempfile, threading, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DEPLOY = os.path.dirname(HERE)
root = tempfile.mkdtemp(prefix='canary-demo-')
os.environ.update(CANARY_ROOT=root, COMPOSE_PROJECT_NAME='canarydemo')
APPS = {'klyro-api': (8787, 18081), 'klyro-web': (8080, 18082), 'klyro-admin': (8080, 18083)}


def sh(*a, check=True):
    return subprocess.run(a, cwd=root, check=check, capture_output=True, text=True).stdout


def build(version, mode='ok'):
    for app, (port, _) in APPS.items():
        df = open(os.path.join(HERE, 'Dockerfile')).read().replace('LABEL', f'ENV PORT={port}\nLABEL')
        subprocess.run(['docker', 'build', '-q', '-t', f'canarydemo/{app}', '--build-arg', f'MODE={mode if app == "klyro-api" else "ok"}', '--build-arg', f'VERSION={version}', '-f', '-', HERE], input=df, text=True, check=True, capture_output=True)


def controller(command, check=True):
    r = subprocess.run([sys.executable, os.path.join(DEPLOY, 'canary.py'), command], capture_output=True, text=True)
    if check and r.returncode:
        raise SystemExit(f'{command} failed:\n{r.stdout[-3000:]}\n{r.stderr[-2000:]}')
    return r


def state():
    return json.load(open(os.path.join(root, 'state.json')))


def setup():
    cfg = json.load(open(os.path.join(DEPLOY, 'canary.json')))
    cfg.update(compose_files=['compose.yml'], env_files=['releases.env'], migrate_command=None, replaces=[], stage_seconds=3, observe_seconds=4, interval=1, ready_timeout=25, ready_successes=2, deploy_timeout=300)
    cfg['worker']['checks'] = 2
    cfg['thresholds'].update(min_requests=10, consecutive_failures=2)
    services = '  caddy:\n    image: caddy:2-alpine\n    volumes: ["./Caddyfile:/etc/caddy/Caddyfile:ro"]\n    ports: ["18081:8081", "18082:8082", "18083:8083"]\n'
    for i, (app, a) in enumerate(cfg['apps'].items()):
        a.update(image=f'canarydemo/{app}', site=f':{8081 + i}', smoke=[{'path': '/health', 'contains': '"ok": true'}] if a.get('canary') else [], directives=['log {', '\toutput stdout', '\tformat json', '}'] if a.get('canary') else [])
        for slot in ('blue', 'green'):
            var = f'{app}_{slot}_IMAGE'.upper().replace('-', '_')
            services += f'  {app}-{slot}:\n    image: ${{{var}:-canarydemo/{app}}}\n    restart: unless-stopped\n'
    services += '  klyro-worker:\n    image: ${KLYRO_WORKER_IMAGE:-canarydemo/klyro-api}\n    restart: unless-stopped\n'
    json.dump(cfg, open(os.path.join(root, 'canary.json'), 'w'))
    open(os.path.join(root, 'compose.yml'), 'w').write('services:\n' + services)
    open(os.path.join(root, 'Caddyfile.tpl'), 'w').write('{\n\tgrace_period 10s\n}\n\n# klyro-routes\n')
    open(os.path.join(root, 'Caddyfile'), 'w').write(':8099 {\n}\n')
    open(os.path.join(root, 'releases.env'), 'w').write('')
    build('v1')
    sh('docker', 'compose', 'up', '-d', 'caddy')
    time.sleep(2)


seen = collections.Counter()
stop = threading.Event()


def traffic(port, path):
    while not stop.is_set():
        try:
            with urllib.request.urlopen(f'http://127.0.0.1:{port}{path}', timeout=10) as r:
                seen[(port, json.loads(r.read().split(b'<')[0])['version'], 'ok')] += 1
        except urllib.error.HTTPError as e:
            seen[(port, 'error', e.code)] += 1
        except Exception as e:
            seen[(port, 'error', type(e).__name__)] += 1
        time.sleep(0.02)


def failures():
    return {k: v for k, v in seen.items() if k[2] != 'ok'}


def check(name, condition, detail=''):
    print(('PASS ' if condition else 'FAIL ') + name + (f'  [{detail}]' if detail else ''), flush=True)
    if not condition:
        raise SystemExit(1)


def scenario(version, mode):
    build(version, mode)
    before = failures()
    seen_before = sum(v for k, v in seen.items() if k[1] == version)
    r = controller('deploy', check=False)
    time.sleep(1)
    s = state()
    new_failures = sum(failures().values()) - sum(before.values())
    reached = sum(v for k, v in seen.items() if k[1] == version) - seen_before
    return r, s, new_failures, reached


try:
    setup()
    controller('bootstrap')
    for port, path in ((18081, '/visit'), (18081, '/visit'), (18081, '/visit'), (18082, '/app'), (18083, '/')):
        threading.Thread(target=traffic, args=(port, path), daemon=True).start()
    time.sleep(1)

    r, s, errors, _ = scenario('v2', 'ok')
    check('a good release is promoted', r.returncode == 0 and s['stable']['release'] == 'v2', s['stable']['release'])
    check('with no failed request', errors == 0, str(failures()))
    check('the previous release stays running', 'Up' in sh('docker', 'compose', 'ps', 'klyro-api-blue'))
    print('     traffic weights used:', [json.loads(l)['weights'] for l in r.stdout.split('\n') if '"traffic"' in l])

    r, s, errors, reached = scenario('v3-unready', 'unready')
    check('an unready candidate is refused', r.returncode != 0 and s['stable']['release'] == 'v2', s['history'][0]['reason'])
    check('and never gets traffic', reached == 0 and errors == 0, f'{reached} requests, {errors} errors')

    r, s, errors, reached = scenario('v4-errors', 'errors')
    check('5xx during the canary rolls back', r.returncode != 0 and s['stable']['release'] == 'v2', s['history'][0]['reason'])
    print(f'     {errors} requests failed before the rollback, {sum(seen.values())} sent in total')
    mark = sum(failures().values())
    time.sleep(3)
    check('after rollback all traffic is healthy again', sum(failures().values()) == mark and list(s['weights'].values()) == [100], str(s['weights']))

    r, s, errors, _ = scenario('v5-crash', 'crash')
    check('a crashing candidate rolls back', r.returncode != 0 and s['stable']['release'] == 'v2', s['history'][0]['reason'])

    build('v6', 'ok')
    first = subprocess.Popen([sys.executable, os.path.join(DEPLOY, 'canary.py'), 'deploy'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    while state()['status'] != 'deploying' or not str(state().get('stage', '')).startswith('canary'):
        time.sleep(0.2)
    second = controller('deploy', check=False)
    check('a second deployment is locked out', second.returncode != 0 and 'another deployment' in second.stderr, second.stderr.strip())
    first.kill()  # no chance to clean up
    first.wait()
    mark = sum(failures().values())
    time.sleep(2)
    check('production keeps serving with the controller dead', sum(failures().values()) == mark)
    controller('recover')
    s = state()
    check('recover puts everything back on stable', s['stable']['release'] == 'v2' and s['status'] == 'idle' and list(s['weights'].values()) == [100], s['history'][0]['reason'])

    mark = sum(failures().values())
    controller('rollback')
    s = state()
    check('rollback by hand returns to the release before', s['stable']['release'] == 'v1' and sum(failures().values()) == mark, s['stable']['release'])
    print('ALL PASSED', sum(seen.values()), 'requests sent')
finally:
    stop.set()
    subprocess.run(['docker', 'compose', 'down', '--remove-orphans', '-t', '2'], cwd=root, capture_output=True)
    shutil.rmtree(root, ignore_errors=True)
