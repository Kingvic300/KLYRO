import hashlib
import hmac
import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

from klyro import Klyro, KlyroError, verify_webhook


class Echo(BaseHTTPRequestHandler):
    """Answers with what it was sent, or refuses /missing and redirects /away."""

    def do_GET(self):
        size = int(self.headers.get('content-length') or 0)
        out = {'method': self.command, 'path': self.path, 'key': self.headers.get('x-klyro-key'), 'body': json.loads(self.rfile.read(size)) if size else None}
        status = 200
        if 'missing' in self.path:
            status, out = 404, {'error': 'No such swap for this app.', 'code': 'not_found'}
        self.send_response(302 if 'away' in self.path else status)
        self.send_header('location', '/v1/elsewhere')
        self.end_headers()
        self.wfile.write(json.dumps(out).encode())

    do_POST = do_GET

    def log_message(self, *_):
        pass


class Calls(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(('127.0.0.1', 0), Echo)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.klyro = Klyro('klyro_test_x', f'http://127.0.0.1:{cls.server.server_port}/')

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_sends_what_it_is_given(self):
        r = self.klyro.create_swap({'amount': '12.50'})
        self.assertEqual(r, {'method': 'POST', 'path': '/v1/connect/swaps', 'key': 'klyro_test_x', 'body': {'amount': '12.50'}})
        self.assertEqual(self.klyro.get_naira_customer('a/b c')['path'], '/v1/connect/naira/customers/a%2Fb%20c')
        self.assertEqual(self.klyro.list_swaps()['path'], '/v1/connect/swaps')
        self.assertEqual(self.klyro.list_swaps('u&1')['path'], '/v1/connect/swaps?customerRef=u%261')
        self.assertEqual(self.klyro.cancel_swap('s1')['body'], {})

    def test_refusals_and_network_errors(self):
        with self.assertRaises(KlyroError) as e:
            self.klyro.get_swap('missing')
        self.assertEqual((e.exception.status, e.exception.code), (404, 'not_found'))
        with self.assertRaises(KlyroError) as e:
            self.klyro.get_swap('away')
        self.assertEqual(e.exception.status, 302)
        with self.assertRaises(KlyroError) as e:
            Klyro('x', 'http://127.0.0.1:9').naira_rate()
        self.assertEqual((e.exception.status, e.exception.code), (0, 'network'))
        self.assertNotIn('klyro_test_x', repr(self.klyro))


class Webhooks(unittest.TestCase):
    def test_signature(self):
        body, t = '{"event":"swap.completed","name":"Adé"}', int(time.time())
        sign = lambda t: f't={t},v1=' + hmac.new(b'whsec', f'{t}.{body}'.encode(), hashlib.sha256).hexdigest()
        self.assertTrue(verify_webhook(body, sign(t), 'whsec'))
        self.assertTrue(verify_webhook(body.encode(), sign(t), 'whsec'))
        for bad in [(body + ' ', sign(t), 'whsec'), (body, sign(t), 'other'), (body, sign(t - 301), 'whsec'), (body, None, 'whsec'), (body, 't=x,v1=é', 'whsec'), (body, f't={t}', 'whsec')]:
            self.assertFalse(verify_webhook(*bad))


if __name__ == '__main__':
    unittest.main()
