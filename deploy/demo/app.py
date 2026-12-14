"""A stand-in for the API and web apps. MODE is baked in at build: ok, unready, errors or crash."""
import json, os, signal, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODE, VERSION = os.environ['MODE'], os.environ['VERSION']
served = 0


class H(BaseHTTPRequestHandler):
    def do_GET(self):
        global served
        ready = self.path == '/v1/health/ready'
        status = 200
        if MODE == 'unready' and ready:
            status = 503
        # Passes every check before launch; fails only once real visitors reach it.
        if MODE in ('errors', 'crash') and self.path == '/visit':
            if MODE == 'crash':
                os._exit(1)
            status = 500
        body = json.dumps({'ok': True, 'version': VERSION}) + '<div id="root">'
        self.send_response(status)
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *a):
        pass


server = ThreadingHTTPServer(('', int(os.environ.get('PORT', 8787))), H)
server.daemon_threads = False  # finish requests in flight before exiting
signal.signal(signal.SIGTERM, lambda *a: threading.Thread(target=server.shutdown).start())
server.serve_forever()
server.server_close()
