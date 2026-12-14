import json
import os
import shutil
import tempfile
import unittest

import canary
from check_migrations import problems


class Fake:
    """A host where each release has a behaviour: ok, unready, errors, crash, migrate."""

    def __init__(self):
        self.release, self.running, self.writes, self.ups, self.workers = 'v1', {}, [], [], 0
        self.behaviour = {}
        self.env = {}
        self.controller = None

    def image(self, ref):
        return f'{ref}@{self.release}', self.release

    def keep(self, *a): pass
    def forget(self, *a): pass
    def notify(self, *a): pass
    def logs(self, *a): return 'logs'
    def memory_percent(self, s): return 10.0

    def up(self, *services):
        env = dict(line.split('=', 1) for line in open(os.path.join(self.controller.root, 'releases.env')).read().split())
        for s in services:
            self.running[s] = env[s.upper().replace('-', '_') + '_IMAGE'].split('@')[1]

    def stop(self, *services):
        for s in services:
            self.running.pop(s, None)

    def migrate(self, service):
        if self.behaviour.get(self.release) == 'migrate':
            raise canary.Failed('migration failed')

    def inspect(self, s):
        if s not in self.running:
            return None
        crashed = self.behaviour.get(self.running[s]) == 'crash' and any('weighted' in w for w in self.writes[-1:])
        return {'running': not crashed, 'restarts': 0, 'oom': False, 'ip': s, 'id': s}

    def request(self, ip, port, path, timeout):
        b = self.behaviour.get(self.running.get(ip))
        return (503 if b == 'unready' else 200), '"ok":true <div id="root"', 0.01

    def access_log(self, since):
        out = []
        for slot in canary.SLOTS:
            svc = f'klyro-api-{slot}'
            status = 500 if self.behaviour.get(self.running.get(svc)) == 'errors' else 200
            out += [json.dumps({'status': status, 'duration': 0.02, 'ts': since + 1, 'resp_headers': {'X-Klyro-Upstream': [f'{svc}:8787']}})] * 30
        return out

    def write_proxy(self, text):
        self.writes.append(text)


class Deploys(unittest.TestCase):
    def setUp(self):
        here = os.path.dirname(os.path.abspath(__file__))
        self.root = tempfile.mkdtemp()
        cfg = json.load(open(os.path.join(here, 'canary.json')))
        cfg.update(stage_seconds=0, observe_seconds=0, interval=0, ready_timeout=0.05, ready_successes=1)
        cfg['worker']['checks'] = 1
        json.dump(cfg, open(os.path.join(self.root, 'canary.json'), 'w'))
        shutil.copy(os.path.join(here, 'Caddyfile.tpl'), self.root)
        self.host = Fake()
        self.c = canary.Controller(self.root, self.host, sleep=lambda s: None)
        self.host.controller = self.c
        self.c.bootstrap()

    def tearDown(self):
        shutil.rmtree(self.root)

    def release(self, name, behaviour='ok'):
        self.host.release, self.host.behaviour[name] = name, behaviour

    def assert_all_on(self, release):
        s = self.c.load()
        self.assertEqual(s['stable']['release'], release)
        self.assertEqual(s['weights'], {s['stable']['slot']: 100})
        self.assertEqual(self.host.running[f'klyro-api-{s["stable"]["slot"]}'], release)
        self.assertEqual(self.host.running['klyro-worker'], release)
        self.assertNotIn('weighted', self.host.writes[-1])

    def test_promotes_in_stages_and_keeps_the_previous_release(self):
        self.release('v2')
        self.c.deploy()
        self.assert_all_on('v2')
        weights = [w.split('weighted_round_robin ')[1].split('\n')[0] for w in self.host.writes if 'weighted' in w]
        self.assertEqual(weights, ['95 5', '90 10', '75 25', '50 50', '25 75'])
        self.assertEqual(self.host.running['klyro-api-blue'], 'v1')  # still up for rollback
        self.c.rollback()
        self.assert_all_on('v1')

    def test_bad_candidates_are_rolled_back(self):
        for name, behaviour, reason in (('bad1', 'unready', 'not ready'), ('bad2', 'errors', '5xx rate'), ('bad3', 'crash', 'crashed'), ('bad4', 'migrate', 'migration')):
            with self.subTest(behaviour):
                self.release(name, behaviour)
                before = len(self.host.writes)
                with self.assertRaises(SystemExit):
                    self.c.deploy()
                self.assert_all_on('v1')
                self.assertIn(reason, self.c.load()['history'][0]['reason'])
                if behaviour in ('unready', 'migrate'):  # never got any traffic
                    self.assertFalse(any('weighted' in w for w in self.host.writes[before:]))

    def test_rollback_still_works_after_a_failed_deploy(self):
        self.release('v2')
        self.c.deploy()
        self.release('bad', 'errors')
        with self.assertRaises(SystemExit):
            self.c.deploy()
        self.c.rollback()
        self.assert_all_on('v1')

    def test_one_at_a_time(self):
        with self.c.lock(), self.assertRaises(SystemExit):
            canary.Controller(self.root, self.host).deploy()

    def test_an_interrupted_deploy_is_undone(self):
        s = self.c.load()
        s['candidate'] = {'slot': 'green', 'release': 'v2', 'images': s['stable']['images']}
        s.update(status='deploying', stage='canary 25%')
        self.c.save(s)
        self.c.recover()
        self.assert_all_on('v1')
        self.assertEqual(self.c.load()['status'], 'idle')

    def test_migration_guard(self):
        self.assertTrue(problems('alter table a drop column b;'))
        self.assertTrue(problems('alter table a rename column b to c;'))
        self.assertFalse(problems('alter table a add column b text; -- drop column later'))
        self.assertFalse(problems('-- contract: nothing reads b since v3\nalter table a drop column b;'))
        here = os.path.dirname(os.path.abspath(__file__))
        self.assertFalse(problems(open(os.path.join(here, '../backend/migrations/069_cancel.sql')).read()))


if __name__ == '__main__':
    unittest.main()
