import http.client
import http.server
import socket
import threading
import unittest
from agentsandbox.transport import PrivatePool


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.server.peers.add(self.client_address)
        if self.path.endswith("/disconnect") and not self.server.lost_read:
            self.server.lost_read = True
            self.close_connection = True
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
            return
        body = b'{"ok":true}'
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.server.mutations += 1
        self.close_connection = True
        self.connection.shutdown(socket.SHUT_RDWR)
        self.connection.close()


class ConnectionPoolTest(unittest.TestCase):
    def test_reuse_and_read_only_recovery(self):
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.peers = set()
        server.lost_read = False
        server.mutations = 0
        threading.Thread(target=server.serve_forever, daemon=True).start()
        pool = PrivatePool("http://127.0.0.1:" + str(server.server_port) + "/api")
        try:
            for _ in range(12):
                self.assertEqual(pool.send("GET", "/value", None, {})[0], 200)
            self.assertEqual(len(server.peers), 1)
            self.assertEqual(pool.send("GET", "/disconnect", None, {})[0], 200)
            self.assertEqual(len(server.peers), 2)
            with self.assertRaises((OSError, http.client.HTTPException)):
                pool.send("POST", "/submit", {"step": "one"}, {})
            self.assertEqual(server.mutations, 1)
        finally:
            pool.close()
            server.shutdown()
            server.server_close()
