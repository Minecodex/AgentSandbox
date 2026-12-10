"""Real password/cookie, revocation and bearer-isolation regression tests."""
import hashlib
import http.cookiejar
import json
import os
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, build_opener, HTTPCookieProcessor, urlopen

state = json.loads(Path(os.environ.get("ASB_CONTROL_FIXTURE_RUN", "artifacts/live/run.json")).read_text(encoding="utf-8"))
base, admin = state["url"], state["admin"]
jar = http.cookiejar.CookieJar()
browser = build_opener(HTTPCookieProcessor(jar))

def call(method, path, body=None, *, opener=browser, headers=None, browser_header=True):
    h = {"Content-Type": "application/json"}
    if browser_header: h["X-ASB-Console"] = "1"
    h.update(headers or {})
    request = Request(base + path, method=method, headers=h, data=None if body is None else json.dumps(body).encode())
    try:
        with opener.open(request, timeout=15) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None, response.headers
    except HTTPError as error:
        raw = error.read()
        return error.code, json.loads(raw) if raw else None, error.headers

def sql(statement):
    return subprocess.check_output(["docker", "exec", "-i", state["prefix"] + "-db", "psql", "-U", "asb", "-Atq", "-v", "ON_ERROR_STOP=1"],
        input=statement, text=True).strip()

machine = build_opener()
machine_headers = {"Authorization": "Bearer " + admin}
assert call("GET", "/auth/session")[0] == 401
assert call("GET", "/admin/projects", opener=machine, headers=machine_headers)[0] == 200
status, error, _ = call("POST", "/auth/session", {"username": "admin", "password": "wrong"})
assert status == 401 and error["message"]["en"] and error["message"]["zh"]
assert not list(jar)
assert call("POST", "/auth/session", {"username": "admin", "password": "admin123"}, browser_header=False)[0] == 403
assert call("POST", "/auth/session", {"username": "admin", "password": "admin123"}, headers={"Origin": "https://foreign.example"})[0] == 403
status, session, headers = call("POST", "/auth/session", {"username": "admin", "password": "admin123"})
assert status == 200 and set(session) == {"username", "expires_at"} and session["username"] == "admin"
assert headers["Cache-Control"] == "no-store"
assert "HttpOnly" in headers["Set-Cookie"] and "SameSite=Strict" in headers["Set-Cookie"] and "Max-Age=43200" in headers["Set-Cookie"]
cookie = next(c for c in jar if c.name == "asb_console")
raw_cookie = cookie.value
digest = hashlib.sha256(raw_cookie.encode()).hexdigest()
assert len(raw_cookie) == 64 and cookie.path == "/api/v1" and cookie.has_nonstandard_attr("HttpOnly")
assert sql(f"SELECT id_hash FROM asb_console_sessions WHERE id_hash='{digest}'") == digest
assert sql(f"SELECT count(*) FROM asb_console_sessions WHERE id_hash='{raw_cookie}'") == "0"
assert call("GET", "/auth/session")[0] == 200
assert call("GET", "/admin/projects")[0] == 200
assert call("GET", "/admin/projects", headers={"Authorization": "Bearer " + "x" * 32})[0] == 403
project = "console-auth-test"
assert call("POST", "/admin/projects", {"id": project, "name": "Auth test", "config": {}}, browser_header=False)[0] == 403
assert call("POST", "/admin/projects", {"id": project, "name": "Auth test", "config": {}}, headers={"Origin": "https://foreign.example"})[0] == 403
assert call("POST", "/admin/projects", {"id": project, "name": "Auth test", "config": {}})[0] == 200
status, key, _ = call("POST", "/admin/projects/" + project + "/keys", {})
assert status == 200
project_headers = {"Authorization": "Bearer " + key["token"]}
assert call("GET", "/admin/projects", headers=project_headers)[0] == 403
assert call("GET", "/projects/" + project + "/operations", headers=project_headers)[0] == 200
assert call("GET", "/projects/other-project/operations", headers=project_headers)[0] == 403

# Restart only the explicitly owned disposable server. Its database keeps the session.
name = state["prefix"] + "-api"
label = subprocess.check_output(["docker", "inspect", "-f", '{{index .Config.Labels "agentsandbox.test-owner"}}', name], text=True).strip()
if label == state["prefix"]:
    subprocess.run(["docker", "restart", "--time", "1", name], check=True, stdout=subprocess.DEVNULL)
    address = subprocess.check_output(["docker", "port", name, "8080/tcp"], text=True).strip()
    base = "http://" + address + "/api/v1"
    for _ in range(80):
        try:
            if urlopen(base.replace("/api/v1", "/readyz"), timeout=2).status == 200: break
        except OSError: pass
        time.sleep(.15)
    assert call("GET", "/auth/session")[0] == 200

assert call("DELETE", "/auth/session")[0] == 204
assert call("GET", "/auth/session")[0] == 401
assert call("GET", "/admin/projects", opener=machine, headers={"Cookie": "asb_console=" + raw_cookie})[0] == 401
assert call("DELETE", "/auth/session")[0] == 204
assert call("POST", "/auth/session", {"username": "admin", "password": "admin123"})[0] == 200
current = next(c.value for c in jar if c.name == "asb_console")
sql(f"UPDATE asb_console_sessions SET expires=now()-interval '1 second' WHERE id_hash='{hashlib.sha256(current.encode()).hexdigest()}';")
assert call("GET", "/auth/session")[0] == 401
assert call("POST", "/auth/session", {"username": "admin", "password": "admin123"})[0] == 200
current = next(c.value for c in jar if c.name == "asb_console")
sql(f"UPDATE asb_console_sessions SET credential_id='obsolete' WHERE id_hash='{hashlib.sha256(current.encode()).hexdigest()}';")
assert call("GET", "/auth/session")[0] == 401
for _ in range(10):
    assert call("POST", "/auth/session", {"username": "admin", "password": "wrong"})[0] == 401
assert call("POST", "/auth/session", {"username": "admin", "password": "wrong"})[0] == 429
assert call("GET", "/admin/projects", opener=machine, headers=machine_headers)[0] == 200
print("Console auth verified password login, HttpOnly cookie, restart persistence, CSRF, bearer isolation, logout replay, expiry, credential version and rate limits")
