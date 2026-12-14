#!/usr/bin/env python3
"""
Canary / blue-green deploys for one Docker Compose host behind Caddy. Standard library only.

    canary.py deploy      release the images now tagged in the config
    canary.py rollback    send everything back to the previous release
    canary.py recover     clean up after an interrupted deploy (also runs before deploy)
    canary.py bootstrap   first run: move the plain services onto the blue slot
    canary.py status      what is serving, at which weights, and the history

Two slots (blue, green) hold one release each. The stable slot is never touched by a deploy.
The API moves to the candidate in weighted steps; the web apps switch at once after that (mixing
two builds of a static app would serve an index whose hashed files the other build does not have).
Workers run in one separate service, updated only after the API is promoted.
"""
import contextlib
import fcntl
import json
import math
import os
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request

SLOTS = ('blue', 'green')
MARK = '# klyro-routes'


class Failed(Exception):
    """The candidate is not good enough; roll back."""


def now():
    return time.time()


def log(event, **data):
    print(json.dumps({'t': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'event': event, **data}), flush=True)


class Docker:
    """Everything that touches the host. Tests replace it."""

    def __init__(self, cfg, root):
        self.cfg, self.root = cfg, root

    def run(self, *args, check=True, timeout=300):
        r = subprocess.run(args, cwd=self.root, capture_output=True, text=True, timeout=timeout)
        if check and r.returncode:
            raise Failed(f'{" ".join(args[:6])}: {(r.stderr or r.stdout).strip()[-600:]}')
        return r.stdout

    def compose(self, *args, **kw):
        cmd = ['docker', 'compose']
        for f in self.cfg.get('env_files', []):
            if os.path.exists(os.path.join(self.root, f)):
                cmd += ['--env-file', f]
        for f in self.cfg['compose_files']:
            cmd += ['-f', f]
        return self.run(*cmd, *args, **kw)

    def image(self, ref):
        """(image id, release name) of a tagged image."""
        i = json.loads(self.run('docker', 'image', 'inspect', ref))[0]
        rev = (i['Config'].get('Labels') or {}).get('org.opencontainers.image.revision')
        return i['Id'], (rev or i['Id'].split(':')[1])[:12]

    def keep(self, image_id, tag):
        """A tag, so that pruning never removes a release we may go back to."""
        self.run('docker', 'tag', image_id, tag)

    def forget(self, tag):
        self.run('docker', 'rmi', tag, check=False)

    def up(self, *services):
        self.compose('up', '-d', '--no-deps', *services)

    def stop(self, *services):
        self.compose('stop', *services, check=False)

    def migrate(self, service):
        self.compose('run', '--rm', '--no-deps', '-T', service, *self.cfg['migrate_command'], timeout=600)

    def inspect(self, service):
        cid = self.compose('ps', '-a', '-q', service).strip().split('\n')[0]
        if not cid:
            return None
        i = json.loads(self.run('docker', 'inspect', cid))[0]
        nets = i['NetworkSettings']['Networks']
        return {
            'running': i['State']['Running'] and not i['State'].get('Restarting'),
            'restarts': i['RestartCount'],
            'oom': i['State']['OOMKilled'],
            'ip': next((n['IPAddress'] for n in nets.values() if n.get('IPAddress')), None),
            'id': cid,
        }

    def memory_percent(self, service):
        s = self.inspect(service)
        if not s or not s['running']:
            return None
        out = self.run('docker', 'stats', '--no-stream', '--format', '{{.MemPerc}}', s['id'], check=False).strip()
        return float(out.rstrip('%')) if out.endswith('%') else None

    def logs(self, service, tail=200):
        return self.compose('logs', '--no-color', '--tail', str(tail), service, check=False)

    def access_log(self, since):
        return self.compose('logs', '--no-color', '--no-log-prefix', '--since', str(int(since)), self.cfg['proxy'], check=False).split('\n')

    def request(self, ip, port, path, timeout):
        """(status, body, seconds) straight to one container, past the proxy."""
        start = now()
        try:
            with urllib.request.urlopen(f'http://{ip}:{port}{path}', timeout=timeout) as r:
                return r.status, r.read(65536).decode('utf-8', 'replace'), now() - start
        except urllib.error.HTTPError as e:
            return e.code, '', now() - start
        except OSError as e:
            return 0, str(e), now() - start

    def write_proxy(self, text):
        """In place, not by rename: a single-file bind mount follows the inode."""
        path = os.path.join(self.root, self.cfg['caddyfile'])
        old = open(path).read() if os.path.exists(path) else ''
        with open(path, 'w') as f:
            f.write(text)
        try:
            self.compose('exec', '-T', self.cfg['proxy'], 'caddy', 'reload', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile', timeout=60)
        except Failed:
            with open(path, 'w') as f:
                f.write(old)
            raise

    def notify(self, message):
        url = os.environ.get('NOTIFY_URL') or self.cfg.get('notify_url')
        if not url:
            return
        body = json.dumps({'text': message, 'content': message}).encode()
        try:
            urllib.request.urlopen(urllib.request.Request(url, body, {'content-type': 'application/json'}), timeout=10)
        except OSError as e:
            log('notify_failed', error=str(e))


class Controller:
    def __init__(self, root, docker=None, sleep=time.sleep):
        self.root = root
        with open(os.path.join(root, os.environ.get('CANARY_CONFIG', 'canary.json'))) as f:
            self.cfg = json.load(f)
        self.docker = docker or Docker(self.cfg, root)
        self.sleep = sleep
        self.state_path = os.path.join(root, 'state.json')
        self.deadline = math.inf

    # ---------------------------------------------------------------- state

    def load(self):
        try:
            with open(self.state_path) as f:
                return json.load(f)
        except FileNotFoundError:
            return {'stable': None, 'previous': None, 'candidate': None, 'status': 'idle', 'weights': {}, 'web': None, 'history': []}

    def save(self, state):
        tmp = self.state_path + '.tmp'
        with open(tmp, 'w') as f:
            json.dump(state, f, indent=1)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.state_path)

    def record(self, state, result, release, reason=None):
        state['history'] = ([{'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'release': release, 'result': result, 'reason': reason}] + state['history'])[:50]

    @contextlib.contextmanager
    def lock(self):
        with open(os.path.join(self.root, 'deploy.lock'), 'w') as f:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise SystemExit('another deployment is running')
            yield

    # ---------------------------------------------------------------- services and routes

    def service(self, app, slot):
        return f'{app}-{slot}'

    def releases_env(self, state):
        """The image each slot runs, for compose. Written from state, so a reboot keeps the same ones."""
        lines = []
        for slot_release in (state['stable'], state['previous'], state['candidate']):
            if not slot_release:
                continue
            for app, image in slot_release['images'].items():
                key = f'{app}_{slot_release["slot"]}_IMAGE'.upper().replace('-', '_')
                lines = [x for x in lines if not x.startswith(key + '=')] + [f'{key}={image}']
        worker = self.cfg.get('worker')
        if worker and state.get('worker_image'):
            lines.append(f'{worker["service"].upper().replace("-", "_")}_IMAGE={state["worker_image"]}')
        with open(os.path.join(self.root, 'releases.env'), 'w') as f:
            f.write('\n'.join(lines) + '\n')

    def render(self, weights, web_slot):
        """The whole Caddyfile: the template with Klyro's sites filled in."""
        blocks = []
        for app, a in self.cfg['apps'].items():
            if a.get('canary'):
                live = [(s, w) for s, w in weights.items() if w > 0]
            else:
                live = [(web_slot, 100)]
            ups = ' '.join(f'{self.service(app, s)}:{a["port"]}' for s, _ in live)
            proxy = [f'\treverse_proxy {ups} {{']
            if len(live) > 1:
                proxy.append('\t\tlb_policy weighted_round_robin ' + ' '.join(str(w) for _, w in live))
                proxy.append('\t\tlb_try_duration 3s')
                proxy += [f'\t\thealth_uri {a["ready"]}', '\t\thealth_interval 5s']
            if a.get('canary'):
                proxy.append('\t\theader_down X-Klyro-Upstream {http.reverse_proxy.upstream.hostport}')
            proxy.append('\t}')
            blocks.append('\n'.join([f'{a["site"]} {{'] + ['\t' + x for x in a.get('directives', [])] + proxy + ['}']))
        with open(os.path.join(self.root, self.cfg['caddy_template'])) as f:
            template = f.read()
        assert MARK in template, f'the Caddy template needs a "{MARK}" line'
        return template.replace(MARK, '\n\n'.join(blocks))

    def route(self, state, candidate_percent, web_slot=None):
        stable = state['stable']['slot']
        other = state['candidate']['slot'] if state['candidate'] else None
        weights = {stable: 100 - candidate_percent}
        if other and candidate_percent:
            weights[other] = candidate_percent
        web = web_slot or state['web'] or stable
        self.docker.write_proxy(self.render(weights, web))
        state['weights'], state['web'] = weights, web
        self.save(state)
        log('traffic', weights=weights, web=web)

    # ---------------------------------------------------------------- checks

    def check_time(self):
        if now() > self.deadline:
            raise Failed('the deployment took longer than its timeout')

    def probe(self, app, slot):
        """Readiness and every smoke test, sent straight to the slot. Returns the problems."""
        a, svc = self.cfg['apps'][app], self.service(app, slot)
        s = self.docker.inspect(svc)
        if not s or not s['running'] or not s['ip']:
            return [f'{svc} is not running']
        out = []
        for t in [{'path': a['ready']}] + a.get('smoke', []):
            status, body, secs = self.docker.request(s['ip'], a['port'], t['path'], self.cfg['request_timeout'])
            if status != t.get('status', 200):
                out.append(f'{svc} {t["path"]} answered {status or "nothing"}')
            elif t.get('contains') and t['contains'] not in body:
                out.append(f'{svc} {t["path"]} did not contain {t["contains"]!r}')
            elif secs > self.cfg['thresholds']['max_probe_seconds']:
                out.append(f'{svc} {t["path"]} took {secs:.1f}s')
        return out

    def alive(self, slot):
        """Crashes, restarts, memory: these fail at once, not after several tries."""
        for app in self.cfg['apps']:
            svc = self.service(app, slot)
            s = self.docker.inspect(svc)
            if not s:
                raise Failed(f'{svc} is gone')
            if s['oom']:
                raise Failed(f'{svc} ran out of memory')
            if s['restarts']:
                raise Failed(f'{svc} restarted {s["restarts"]} time(s)')
            if not s['running']:
                raise Failed(f'{svc} crashed')

    def wait_ready(self, slot):
        end = now() + self.cfg['ready_timeout']
        needed, good, problems = self.cfg['ready_successes'], 0, []
        while now() < end:
            self.check_time()
            problems = [p for app in self.cfg['apps'] for p in self.probe(app, slot)]
            good = 0 if problems else good + 1
            if good >= needed:
                self.alive(slot)
                return
            self.sleep(self.cfg['interval'])
        raise Failed('not ready in time: ' + '; '.join(problems[:3]))

    def metrics(self, app, since):
        """Per slot, from the proxy's access log: requests, 5xx rate, p95 seconds."""
        port = self.cfg['apps'][app]['port']
        seen = {s: ([], []) for s in SLOTS}
        for line in self.docker.access_log(since):
            try:
                e = json.loads(line[line.index('{'):])
                up = e['resp_headers']['X-Klyro-Upstream'][0]
                status, duration, ts = int(e['status']), float(e['duration']), float(e['ts'])
            except (ValueError, KeyError, IndexError, TypeError):
                continue
            for s in SLOTS:
                if up == f'{self.service(app, s)}:{port}' and ts >= since:
                    seen[s][0].append(status)
                    seen[s][1].append(duration)
        out = {}
        for s, (statuses, durations) in seen.items():
            n = len(statuses)
            out[s] = {
                'requests': n,
                'error_rate': sum(x >= 500 for x in statuses) / n if n else 0.0,
                'p95': sorted(durations)[max(0, math.ceil(0.95 * n) - 1)] if n else 0.0,
            }
        return out

    def compare(self, slot, stable_slot, since):
        t, out = self.cfg['thresholds'], []
        for app, a in self.cfg['apps'].items():
            if not a.get('canary'):
                continue
            m = self.metrics(app, since)
            c, s = m[slot], m[stable_slot]
            log('metrics', app=app, candidate=c, stable=s)
            if c['requests'] < t['min_requests']:
                continue
            allowed = max(t['max_error_rate'], s['error_rate'] + t['max_error_rate_increase'])
            if c['error_rate'] > allowed:
                out.append(f'5xx rate {c["error_rate"]:.1%} (stable {s["error_rate"]:.1%})')
            limit = max(t['latency_floor_seconds'], s['p95'] * t['max_latency_ratio'] if s['requests'] >= t['min_requests'] else t['max_p95_seconds'])
            if c['p95'] > limit:
                out.append(f'p95 latency {c["p95"]:.2f}s (limit {limit:.2f}s)')
        return out

    def watch(self, state, seconds, stage):
        """One verification window. Fails after several bad checks in a row, never on a single blip."""
        slot, stable = state['candidate']['slot'], state['stable']['slot']
        start = now()
        bad = 0
        while True:
            self.sleep(self.cfg['interval'])
            self.check_time()
            self.alive(slot)
            problems = [p for app in self.cfg['apps'] for p in self.probe(app, slot)]
            problems += self.compare(slot, stable, start)
            for app in self.cfg['apps']:
                used = self.docker.memory_percent(self.service(app, slot))
                if used is not None and used > self.cfg['thresholds']['max_memory_percent']:
                    problems.append(f'{app} uses {used:.0f}% of its memory limit')
            bad = bad + 1 if problems else 0
            log('check', stage=stage, ok=not problems, problems=problems, consecutive=bad)
            if bad >= self.cfg['thresholds']['consecutive_failures']:
                raise Failed(f'at {stage}: ' + '; '.join(problems[:3]))
            if now() - start >= seconds and not bad:
                return

    # ---------------------------------------------------------------- commands

    def deploy(self):
        with self.lock():
            self._recover()
            state = self.load()
            if not state['stable']:
                raise SystemExit('no stable release yet: run "canary.py bootstrap" first')
            images, release = self.current_images()
            if images == state['stable']['images']:
                log('nothing_to_deploy', release=release)
                return
            self.deadline = now() + self.cfg['deploy_timeout']
            slot = next(s for s in SLOTS if s != state['stable']['slot'])
            previous = state['previous']
            state['candidate'] = {'slot': slot, 'release': release, 'images': images}
            # The idle slot held the release before last. Its image stays tagged, so rollback still has it.
            state['status'] = 'deploying'
            self.releases_env(state)
            self.save(state)
            log('deploy_start', release=release, slot=slot, stable=state['stable']['release'])
            try:
                for app, image in images.items():
                    self.docker.keep(image, f'{app}:rel-{release}')
                api = next(a for a, v in self.cfg['apps'].items() if v.get('canary'))
                if self.cfg.get('migrate_command'):
                    state['stage'] = 'migrate'
                    self.save(state)
                    self.docker.migrate(self.service(api, slot))
                state['stage'] = 'starting'
                self.save(state)
                self.docker.up(*[self.service(a, slot) for a in self.cfg['apps']])
                self.wait_ready(slot)
                for percent in self.cfg['stages']:
                    state['stage'] = f'canary {percent}%'
                    self.route(state, percent)
                    self.watch(state, self.cfg['stage_seconds'], state['stage'])
                state['stage'] = 'web switch'
                self.route(state, 100, web_slot=slot)
                state['stage'] = 'observe'
                self.watch(state, self.cfg['observe_seconds'], 'observe')
                self.update_worker(state, images)
            except BaseException as e:  # including a signal or a bug: production goes back to stable
                self.abort(state, str(e) or type(e).__name__)
                self.save(state)
                if not isinstance(e, Exception):
                    raise
                raise SystemExit(f'deployment failed and was rolled back: {e}')
            # Promote. The old release keeps running, unrouted, for an instant rollback.
            state['previous'], state['stable'], state['candidate'] = state['stable'], state['candidate'], None
            state.update(status='idle', stage=None, weights={slot: 100}, web=slot)
            self.record(state, 'promoted', release)
            self.releases_env(state)
            self.save(state)
            self.cleanup(state, previous)
            log('promoted', release=release)
            self.docker.notify(f'Klyro {release} is live')

    def current_images(self):
        images, release = {}, None
        for app, a in self.cfg['apps'].items():
            images[app], rel = self.docker.image(a['image'])
            if a.get('canary'):
                release = rel
        return images, release

    def update_worker(self, state, images):
        w = self.cfg.get('worker')
        if not w:
            return
        state['stage'] = 'worker'
        self.save(state)
        before = state.get('worker_image')
        state['worker_image'] = images[w['image_of']]
        self.releases_env(state)
        try:
            self.docker.up(w['service'])
            for _ in range(w.get('checks', 6)):
                self.sleep(self.cfg['interval'])
                s = self.docker.inspect(w['service'])
                if not s or not s['running'] or s['restarts']:
                    raise Failed('the worker did not stay up')
        except BaseException:
            state['worker_image'] = before
            self.releases_env(state)
            self.docker.up(w['service'])
            raise

    def abort(self, state, reason):
        cand = state['candidate']
        log('rollback', release=cand['release'], reason=reason)
        # Traffic first: nothing else matters until everything is on stable again.
        state['candidate_failed'] = True
        self.route(state, 0, web_slot=state['stable']['slot'])
        path = os.path.join(self.root, 'failed', f'{cand["release"]}-{int(now())}.log')
        os.makedirs(os.path.dirname(path), exist_ok=True)
        services = [self.service(a, cand['slot']) for a in self.cfg['apps']]
        with contextlib.suppress(Exception), open(path, 'w') as f:
            f.write(reason + '\n\n' + '\n'.join(self.docker.logs(s) for s in services))
        # Stopped, not removed: the container and its image stay for debugging.
        self.docker.stop(*services)
        state.update(candidate=None, status='idle', stage=None)
        state.pop('candidate_failed', None)
        self.record(state, 'failed', cand['release'], reason)
        self.save(state)
        self.docker.notify(f'Klyro {cand["release"]} failed and was rolled back: {reason}. Logs: {path}')

    def _recover(self):
        state = self.load()
        if state['status'] != 'deploying' or not state['candidate']:
            return
        self.releases_env(state)
        self.docker.up(*[self.service(a, state['stable']['slot']) for a in self.cfg['apps']])
        self.abort(state, f'the deployment was interrupted at {state.get("stage")}')
        w = self.cfg.get('worker')
        if w and state.get('worker_image'):
            state['worker_image'] = state['stable']['images'][w['image_of']]
            self.releases_env(state)
            self.save(state)
            self.docker.up(w['service'])

    def recover(self):
        with self.lock():
            self._recover()

    def rollback(self):
        with self.lock():
            self._recover()
            state = self.load()
            old = state['previous']
            if not old:
                raise SystemExit('there is no previous release to go back to')
            # A failed deploy may have used its slot since: start it again in whichever slot is idle.
            old['slot'] = next(s for s in SLOTS if s != state['stable']['slot'])
            self.releases_env(state)
            self.docker.up(*[self.service(a, old['slot']) for a in self.cfg['apps']])
            self.wait_ready(old['slot'])
            state['stable'], state['previous'] = old, state['stable']
            state['web'] = old['slot']
            self.route(state, 0, web_slot=old['slot'])
            self.update_worker(state, old['images'])
            state.update(status='idle', stage=None)
            self.record(state, 'rolled_back', old['release'], 'by hand')
            self.releases_env(state)
            self.save(state)
            self.docker.notify(f'Klyro rolled back by hand to {old["release"]}')

    def bootstrap(self):
        with self.lock():
            state = self.load()
            if state['stable']:
                raise SystemExit('already bootstrapped')
            images, release = self.current_images()
            state['stable'] = {'slot': 'blue', 'release': release, 'images': images}
            for app, image in images.items():
                self.docker.keep(image, f'{app}:rel-{release}')
            self.releases_env(state)
            self.docker.up(*[self.service(a, 'blue') for a in self.cfg['apps']])
            self.wait_ready('blue')
            self.route(state, 0, web_slot='blue')
            # The plain services leave only now that nothing routes to them; then the one worker starts.
            if self.cfg.get('replaces'):
                self.docker.stop(*self.cfg['replaces'])
            self.update_worker(state, images)
            state['stage'] = None
            self.record(state, 'bootstrapped', release)
            self.releases_env(state)
            self.save(state)

    def cleanup(self, state, dropped):
        """Old release tags, beyond the number kept and never one in use."""
        keep = {r['release'] for r in (state['stable'], state['previous']) if r}
        promoted = [h['release'] for h in state['history'] if h['result'] == 'promoted']
        keep.update(promoted[: self.cfg.get('keep_releases', 5)])
        for release in promoted[self.cfg.get('keep_releases', 5) :] + ([dropped['release']] if dropped else []):
            if release not in keep:
                for app in self.cfg['apps']:
                    self.docker.forget(f'{app}:rel-{release}')

    def status(self):
        s = self.load()
        brief = lambda r: r and {'release': r['release'], 'slot': r['slot']}
        print(json.dumps({'status': s['status'], 'stage': s.get('stage'), 'stable': brief(s['stable']), 'previous': brief(s['previous']), 'candidate': brief(s['candidate']), 'traffic': s['weights'], 'web': s['web'], 'history': s['history'][:10]}, indent=2))


def main(argv):
    command = argv[1] if len(argv) > 1 else ''
    if command not in ('deploy', 'rollback', 'recover', 'bootstrap', 'status'):
        raise SystemExit(__doc__)

    def interrupted(number, _frame):
        raise KeyboardInterrupt(f'signal {number}')

    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, interrupted)
    getattr(Controller(os.environ.get('CANARY_ROOT') or os.path.dirname(os.path.abspath(__file__))), command)()


if __name__ == '__main__':
    main(sys.argv)
