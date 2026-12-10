"""One private origin and a bounded, thread-safe pool of reusable HTTP connections."""

import http.client
import json
import os
import queue
import ssl
import threading
import time
from urllib.parse import urlsplit


class PrivatePool:
    def __init__(self, root, limit=8):
        url = urlsplit(root)
        self.scheme, self.host, self.port, self.prefix = (
            url.scheme,
            url.hostname,
            url.port,
            url.path.rstrip("/"),
        )
        self.context = (
            ssl.create_default_context(cafile=os.environ.get("SANDBOX_CA_FILE"))
            if self.scheme == "https"
            else None
        )
        self.idle = queue.LifoQueue(limit)
        self.slots = threading.BoundedSemaphore(limit)
        self.closed = False
        self.lock = threading.Lock()

    def close(self):
        with self.lock:
            self.closed = True
            while not self.idle.empty():
                self.idle.get_nowait().close()

    def _connection(self):
        with self.lock:
            if self.closed:
                raise OSError("Client closed")
            try:
                return self.idle.get_nowait()
            except queue.Empty:
                pass
        if self.context:
            return http.client.HTTPSConnection(
                self.host, self.port, timeout=45, context=self.context
            )
        return http.client.HTTPConnection(self.host, self.port, timeout=45)

    def send(self, method, path, body, headers):
        # Only read-only observations may retry a disconnected transport. A mutation
        # may already have been accepted even when the caller never saw its response.
        attempts = 3 if method in ("GET", "HEAD") else 1
        payload = None if body is None else json.dumps(body).encode()
        with self.slots:
            for attempt in range(attempts):
                conn = self._connection()
                try:
                    conn.request(
                        method, self.prefix + path, body=payload, headers=headers
                    )
                    res = conn.getresponse()
                    data = res.read()
                    status, received_headers = res.status, res.headers
                    with self.lock:
                        if self.closed or res.will_close:
                            conn.close()
                        else:
                            self.idle.put_nowait(conn)
                    return status, data, received_headers
                except (OSError, http.client.HTTPException):
                    conn.close()
                    if attempt + 1 == attempts:
                        raise
                    time.sleep((0.05, 0.2)[attempt])
