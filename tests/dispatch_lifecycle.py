"""Real API/Worker/mTLS regressions; provider identities are isolated DB fixtures.

No synthetic receipt in this file represents a physical Docker or VM deletion.
tests/docker_workflow.py independently covers actual native execution and release.
"""

import hashlib
import http.client
import json
import os
import socket
import ssl
import subprocess
import tempfile
import time
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from jsonschema import Draft202012Validator


class ControlFixture:
    def __init__(self):
        state = Path(os.environ.get("ASB_CONTROL_FIXTURE_RUN", "artifacts/live/run.json"))
        self.run = json.loads(state.read_text(encoding="utf-8"))
        assert not self.run.get("cleaned"), "Start the isolated test deployment first"
        self.id = "dispatch-" + uuid.uuid4().hex[:12]
        self.root = "/projects/" + self.id
        self.tmp = tempfile.TemporaryDirectory(prefix="agentsandbox-dispatch-")
        self.report = dict(
            manager_revision=1,
            runtimes=["docker"],
            capacity={"cpu": 64, "memory_gib": 64, "disk_gib": 256},
            capabilities=dict(files=True, interrupt=True, snapshot=True, pause=True, shell=True),
        )
        issuer = Path(self.run.get("pki_dir", "artifacts/live"))
        ca = x509.load_pem_x509_certificate((issuer / "ca.crt").read_bytes())
        cakey = serialization.load_pem_private_key((issuer / "ca.key").read_bytes(), None)
        key = ec.generate_private_key(ec.SECP256R1())
        now = datetime.now(timezone.utc)
        cert = (
            x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, self.id)]))
            .issuer_name(ca.subject)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=1))
            .not_valid_after(now + timedelta(hours=1))
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.CLIENT_AUTH]), False)
            .sign(cakey, hashes.SHA256())
        )
        tmp = Path(self.tmp.name)
        (tmp / "cert.pem").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
        (tmp / "key.pem").write_bytes(key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ))
        self.context = ssl.create_default_context(cafile=str(issuer / "ca.crt"))
        self.context.load_cert_chain(str(tmp / "cert.pem"), str(tmp / "key.pem"))
        address = subprocess.check_output([
            "docker", "port", self.run["prefix"] + "-api", "8443/tcp",
        ], text=True).strip()
        self.port = int(address.rsplit(":", 1)[1])
        self.registration = dict(
            id=self.id, name=self.id, kind="docker",
            fingerprint=cert.fingerprint(hashes.SHA256()).hex(),
        )
        self.check(200, self.api("POST", "/admin/managers", self.registration))
        self.config = dict(manager_ids=[self.id], default_manager_id=self.id, parallel=8)
        self.project()
        assert self.poll() is None

    def api(self, method, path, body=None, token=None):
        headers = {"Authorization": "Bearer " + (token or self.run["admin"]),
                   "Content-Type": "application/json", "Idempotency-Key": uuid.uuid4().hex}
        req = Request(self.run["url"] + path, method=method, headers=headers,
                      data=None if body is None else json.dumps(body).encode())
        try:
            with urlopen(req, timeout=10) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, json.load(error)

    def internal(self, path, payload):
        conn = http.client.HTTPConnection("api", self.port, timeout=10)
        conn.sock = self.context.wrap_socket(
            socket.create_connection(("127.0.0.1", self.port), timeout=10), server_hostname="api")
        try:
            conn.request("PUT" if isinstance(payload, bytes) else "POST",
                         "/internal/managers/" + self.id + path,
                         body=payload if isinstance(payload, bytes) else json.dumps(payload).encode(),
                         headers={"Content-Type": "application/json"})
            response = conn.getresponse()
            content = response.read()
            return response.status, json.loads(content) if content else None
        finally:
            conn.close()

    @staticmethod
    def check(status, result):
        assert result[0] == status, result
        return result[1]

    def sql(self, statement):
        return subprocess.check_output([
            "docker", "exec", "-i", self.run["prefix"] + "-db", "psql", "-U", "asb",
            "-Atq", "-v", "ON_ERROR_STOP=1",
        ], input=statement, text=True).strip()

    @staticmethod
    def wait(check, timeout=12):
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            value = check()
            if value:
                return value
            time.sleep(0.1)
        raise AssertionError("Expected a durable state transition")

    def project(self, **changes):
        return self.check(200, self.api("POST", "/admin/projects", dict(
            id=self.id, name=self.id, config=self.config, **changes)))

    def manager(self, enabled):
        self.check(200, self.api("POST", "/admin/managers", {**self.registration, "enabled": enabled}))

    def poll(self, delivery=False):
        report = {"lane": "delivery", "manager_revision": 1} if delivery else self.report
        return self.check(200, self.internal("/poll", report))["task"]

    def ack(self, task, state="succeeded", **changes):
        result = dict(state=state, native=task["native"])
        if task["kind"] == "run":
            now = datetime.now(timezone.utc).isoformat()
            result.update(id=task["attempt"], started_at=now, finished_at=now,
                          remote_exit_confirmed=True, exit_code=0, source="executor",
                          stdout="fixture", stderr="", changes=[], outputs=[])
        result.update(changes)
        return self.internal("/tasks/" + quote(task["task_id"], safe=""),
                             {"generation": task["generation"], "result": result})

    def box(self, state="running"):
        box = "box-" + uuid.uuid4().hex
        spec = json.dumps(dict(
            mode="create", runtime="docker", workspace_key=box, metadata={"team": "before"},
            network={"mode": "inherit"}, resources={"cpu": 0.125, "memory_gib": 0.125, "disk_gib": 1},
        ))
        self.sql(f"""INSERT INTO asb_env(id,project,manager,revision,spec,name,key,signature,native,state,expires)
            VALUES('{box}','{self.id}','{self.id}',1,'{spec}','fixture','{box}','fixture',
                   'provider-{box}','{state}',now()+interval '1 hour');""")
        return box

    def submit(self, box=None, **extra):
        environment = {"mode": "connect", "sandbox_id": box} if box else {
            "mode": "create", "runtime": "docker", "artifact": {"kind": "image", "ref": "fixture"}}
        return self.check(202, self.api("POST", self.root + "/operations", dict(
            session_id="session", environment=environment, call={"type": "exec", "argv": ["true"]},
            **extra)))

    def get(self, suffix):
        return self.check(200, self.api("GET", self.root + suffix))

    def force_due(self, task):
        self.sql(f"UPDATE asb_tasks SET due=now(),leased_until=now()-interval '1 second' WHERE id='{task['task_id']}' AND manager='{self.id}';")

    def close(self):
        try:
            self.sql(f"""UPDATE asb_tasks SET done=true WHERE manager='{self.id}';
                UPDATE asb_ops SET state='cancelled',terminal_at=now() WHERE project='{self.id}' AND state IN('running','provisioning','waiting','unknown');
                UPDATE asb_env SET state='terminated' WHERE project='{self.id}';
                UPDATE asb_managers SET enabled=false WHERE id='{self.id}';""")
        finally:
            self.tmp.cleanup()


class DispatchLifecycle(unittest.TestCase):
    def setUp(self):
        self.f = ControlFixture()
        self.addCleanup(self.f.close)

    def test_disabled_manager_blocks_unclaimed_commands_and_files(self):
        f = self.f
        op = f.submit(f.box(), outputs=[{"path": "required.txt", "required": True}])
        f.manager(False)
        self.assertIsNone(f.poll())
        self.assertEqual(f.get("/operations/" + op["operation_id"])["state"], "blocked")
        files = f.get("/operations/" + op["operation_id"] + "/outputs")["items"]
        self.assertEqual([(x["status"], x["reason_code"]) for x in files], [("failed", "admission_changed")])
        self.assertEqual(f.sql(f"SELECT generation||'/'||done FROM asb_tasks WHERE op='{op['operation_id']}'"), "0/true")
        f.manager(True)
        self.assertIsNone(f.poll(), "reenabling must not replay a blocked command")

    def test_disabled_manager_blocks_creation_before_native_allocation(self):
        f = self.f
        op = f.submit(outputs=[{"path": "required.txt", "required": True}])
        standalone = f.check(202, f.api("POST", f.root + "/environments", {
            "name": "standalone", "environment": {"runtime": "docker"}}))
        f.manager(False)
        self.assertIsNone(f.poll())
        self.assertEqual(f.get("/operations/" + op["operation_id"])["state"], "blocked")
        for box in [op["sandbox_id"], standalone["sandbox_id"]]:
            self.assertIsNone(f.get("/environments/" + box)["backend_instance_id"])
            self.assertEqual(f.sql(f"SELECT generation||'/'||done FROM asb_tasks WHERE env='{box}' AND kind='create'"), "0/true")

    def test_first_dispatch_rechecks_project_grant_and_credential(self):
        f = self.f
        for change in ["grant", "project", "credential"]:
            with self.subTest(change=change):
                key = f.check(200, f.api("POST", f"/admin/projects/{f.id}/keys", {}))
                box = f.box()
                op = f.check(202, f.api("POST", f.root + "/operations", {
                    "session_id": "session", "environment": {"mode": "connect", "sandbox_id": box},
                    "call": {"type": "exec", "argv": ["true"]}}, token=key["token"]))
                if change == "grant":
                    f.config["manager_ids"] = []
                    f.config.pop("default_manager_id")
                    f.project()
                elif change == "project":
                    f.project(enabled=False)
                else:
                    f.check(200, f.api("DELETE", f"/admin/projects/{f.id}/keys/{key['id']}"))
                self.assertIsNone(f.poll())
                self.assertEqual(f.get("/operations/" + op["operation_id"])["state"], "blocked")
                f.config["manager_ids"] = [f.id]
                f.config["default_manager_id"] = f.id
                f.project(enabled=True)

    def test_allocated_object_waits_for_guest_before_leasing_first_command(self):
        f = self.f
        op = f.submit()
        create = f.poll()
        self.assertEqual(create["kind"], "create")
        native = "provider-" + create["sandbox"]
        now = datetime.now(timezone.utc).isoformat()
        f.check(200, f.ack(create, "allocated", native=native, node="fixture", object_created_at=now))
        # Keep the readiness probe pending while the separate run task is due.
        f.sql(f"UPDATE asb_tasks SET due=now()+interval '30 seconds' WHERE id='{create['task_id']}'")
        self.assertIsNone(f.poll())
        self.assertEqual(f.sql(f"SELECT generation||'/'||done FROM asb_tasks WHERE op='{op['operation_id']}' AND kind='run'"), "0/false")
        self.assertEqual(f.get("/environments/"+create["sandbox"])["state"], "provisioning")
        f.force_due(create)
        probe = f.poll()
        self.assertEqual(probe["task_id"], create["task_id"])
        f.check(200, f.ack(probe, "ready", native=native, node="fixture", object_created_at=now, ready_at=now))
        run = f.poll()
        self.assertEqual((run["kind"], run["operation"], run["native"]), ("run",op["operation_id"],native))
        f.check(200,f.ack(run))
        release = f.wait(f.poll)
        f.check(200,f.ack(release,"deleted"))
        self.assertIsNone(f.poll())

    def test_release_receipt_fences_late_create_ready_ack(self):
        f = self.f
        box = f.check(202,f.api("POST",f.root+"/environments",{"name":"slow-guest","environment":{"runtime":"docker"}}))["sandbox_id"]
        create = f.poll()
        native = "provider-"+box
        f.check(200,f.ack(create,"allocated",native=native,node="fixture"))
        f.force_due(create)
        probe = f.poll()
        f.check(202,f.api("DELETE", f.root+"/environments/"+box))
        release = f.poll()
        self.assertEqual(release["kind"], "release")
        f.check(200,f.ack(release,"deleted"))
        self.assertEqual(f.sql(f"SELECT done FROM asb_tasks WHERE id='{probe['task_id']}'"), "t")
        # Model an older installation with a leased probe for the released object.
        f.sql(f"UPDATE asb_tasks SET done=false WHERE id='{probe['task_id']}'")
        f.check(200,f.ack(probe,"ready",native=native,node="fixture"))
        self.assertEqual(f.get("/environments/"+box)["state"],"terminated")
        self.assertEqual(f.sql(f"SELECT done FROM asb_tasks WHERE id='{probe['task_id']}'"), "t")
        self.assertIsNone(f.poll())

    def test_disabled_manager_can_finish_guest_readiness_without_starting_business(self):
        f = self.f
        op = f.submit()
        create = f.poll()
        self.assertEqual(create["kind"], "create")
        native = "provider-" + create["sandbox"]
        now = datetime.now(timezone.utc).isoformat()
        f.check(200, f.ack(create, "allocated", native=native, node="fixture", object_created_at=now))
        f.manager(False)
        f.force_due(create)
        original = f.poll()
        self.assertEqual(original["native"], native)
        f.check(200, f.ack(original, "ready", native=native, node="fixture", object_created_at=now, ready_at=now))
        release = f.poll()
        self.assertEqual(release["kind"], "release")
        self.assertEqual(f.get("/operations/" + op["operation_id"])["state"], "blocked")
        f.check(200, f.ack(release, "deleted"))

    def test_creation_cancelled_before_first_lease_only_probes_absence(self):
        f = self.f
        created = f.check(202, f.api("POST", f.root + "/environments", {
            "name": "cancelled-before-lease", "environment": {"runtime": "docker"}}))
        box = created["sandbox_id"]
        f.check(202, f.api("DELETE", f.root + "/environments/" + box))
        f.manager(False)
        task = f.poll()
        self.assertEqual((task["kind"], task["payload"]["env_state"]), ("create", "draining"))
        self.assertIsNone(task["native"])
        f.check(200, f.ack(task, "absent"))
        receipt = f.get("/environments/" + box)
        self.assertEqual((receipt["state"], receipt["release"]["state"]), ("terminated", "confirmed"))
        self.assertIsNone(f.poll())

    def test_disabled_manager_can_reconcile_deliver_and_release_original_work(self):
        f = self.f
        box = f.box()
        op = f.submit(box, outputs=[{"path": "result.txt", "required": True}])
        task = f.poll()
        self.assertEqual(task["operation"], op["operation_id"])
        f.check(200, f.ack(task, "running"))
        f.manager(False)
        f.force_due(task)
        retry = f.poll()
        self.assertEqual((retry["task_id"], retry["attempt"]), (task["task_id"], task["attempt"]))
        data = b"original bytes after disable"
        f.check(200, f.ack(retry, outputs=[dict(
            path="result.txt", status="staged", size_bytes=len(data), sha256=hashlib.sha256(data).hexdigest())]))
        upload = f.poll(delivery=True)
        self.assertEqual(upload["kind"], "upload")
        file = f.get("/operations/" + op["operation_id"] + "/outputs")["items"][0]
        f.check(200, f.internal(f"/outputs/{op['operation_id']}/{file['output_id']}", data))
        f.check(200, f.ack(upload, "uploaded"))
        f.check(202, f.api("DELETE", f.root + "/environments/" + box))
        release = f.poll()
        self.assertEqual(release["kind"], "release")
        f.check(200, f.ack(release, "deleted"))
        self.assertEqual(f.get("/environments/" + box)["state"], "terminated")

    def test_unclaimed_lifecycle_is_cancelled_before_release(self):
        f = self.f
        for action in ["snapshot", "pause", "resume"]:
            with self.subTest(action=action):
                box = f.box("paused" if action == "resume" else "running")
                path = f.root + "/environments/" + box
                task = f.check(200, f.api("POST", path + "/lifecycle/" + action, {}))
                f.check(409, f.api("POST", path + "/lifecycle/" + action, {}))
                f.check(202, f.api("DELETE", path))
                release = f.poll()
                self.assertEqual(release["kind"], "release")
                f.check(200, f.ack(release, "deleted"))
                self.assertIsNone(f.poll())
                self.assertEqual(f.get("/environments/" + box)["state"], "terminated")
                self.assertEqual(f.sql(f"SELECT generation||'/'||done FROM asb_tasks WHERE id='{task['task_id']}'"), "0/true")
                # A late acknowledgement cannot restore the cancelled lifecycle or create a snapshot.
                f.check(200, f.internal("/tasks/" + quote(task["task_id"], safe=""), {
                    "generation": 0, "result": {"state": "running", "native": release["native"]}}))
                if action == "snapshot":
                    f.check(200, f.internal("/snapshots/" + task["task_id"], {"generation": 0, "files": []}))
                    self.assertEqual(f.sql(f"SELECT count(*) FROM asb_sources WHERE id='{task['task_id']}'"), "0")
                self.assertEqual(f.get("/environments/" + box)["state"], "terminated")
                # Cancelled op-less tasks cannot pin an expired environment indefinitely.
                f.sql(f"UPDATE asb_env SET released=now()-interval '8 days' WHERE id='{box}';")
        f.wait(lambda: f.sql(f"SELECT count(*) FROM asb_env WHERE project='{f.id}'") == "0", timeout=30)

    def test_claimed_lifecycle_settles_before_native_release(self):
        f = self.f
        for action in ["snapshot", "pause", "resume"]:
            with self.subTest(action=action):
                box = f.box("paused" if action == "resume" else "running")
                path = f.root + "/environments/" + box
                f.check(200, f.api("POST", path + "/lifecycle/" + action, {}))
                task = f.poll()
                self.assertEqual(task["kind"], action)
                receipt = f.check(202, f.api("DELETE", path))
                self.assertEqual(receipt["reason"], "lifecycle_pending")
                contract = json.loads(Path("docs/contracts/execution.openapi.json").read_text(encoding="utf-8"))
                Draft202012Validator({"$ref": "#/components/schemas/EnvironmentReleaseReceipt",
                                      "components": contract["components"]}).validate(receipt)
                self.assertIsNone(f.poll())

                self.assertEqual(f.sql(f"SELECT count(*) FROM asb_tasks WHERE env='{box}' AND kind='release'"), "0")
                f.force_due(task)
                retry = f.poll()
                self.assertEqual(retry["task_id"], task["task_id"])
                self.assertEqual(retry["generation"], task["generation"] + 1)
                f.check(409, f.ack(task, "running"))
                if action == "snapshot":
                    f.check(200, f.internal("/snapshots/" + retry["task_id"], {
                        "generation": retry["generation"], "files": []}))
                    f.check(200, f.ack(retry, "snapshot"))
                else:
                    f.check(200, f.ack(retry, "paused" if action == "pause" else "running"))
                self.assertEqual(f.get("/environments/" + box)["state"], "draining")
                release = f.wait(f.poll)
                self.assertEqual(release["kind"], "release")
                f.check(200, f.ack(release, "deleted"))
                self.assertEqual(f.get("/environments/" + box)["state"], "terminated")
                self.assertIsNone(f.poll())

    def test_shell_open_is_cancelled_or_joined_and_late_close_never_dispatches(self):
        f = self.f
        for claimed in [False, True]:
            with self.subTest(claimed=claimed):
                box = f.box()
                path = f.root + "/environments/" + box
                shell = f.check(200, f.api("POST", path + "/shell-sessions", {}))
                task = f.poll() if claimed else None
                receipt = f.check(202, f.api("DELETE", path))
                if claimed:
                    self.assertEqual(receipt["reason"], "lifecycle_pending")
                    self.assertIsNone(f.poll())
                    f.check(200, f.ack(task, "open", cwd="/workspace"))
                release = f.wait(f.poll)
                self.assertEqual(release["kind"], "release")
                f.check(200, f.ack(release, "deleted"))
                shell_path = path + "/shell-sessions/" + shell["session_id"]
                self.assertEqual(f.check(200, f.api("GET", shell_path))["state"], "closed")
                f.check(200, f.api("DELETE", shell_path))
                self.assertIsNone(f.poll())
                self.assertEqual(f.check(200, f.api("GET", shell_path))["state"], "closed")

    def test_shell_close_does_not_complete_on_a_still_open_guest(self):
        f = self.f
        box = f.box()
        path = f.root + "/environments/" + box
        shell = f.check(200, f.api("POST", path + "/shell-sessions", {}))
        opening = f.poll()
        shell_path = path + "/shell-sessions/" + shell["session_id"]
        f.check(200, f.api("DELETE", shell_path))
        f.check(200, f.ack(opening, "open", cwd="/workspace"))
        self.assertEqual(f.check(200, f.api("GET", shell_path))["state"], "closing")
        closing = f.poll()
        self.assertEqual(closing["kind"], "shell_close")
        f.check(200, f.ack(closing, "open", cwd="/workspace"))
        self.assertEqual(f.sql(f"SELECT done FROM asb_tasks WHERE id='{closing['task_id']}'"), "f")
        self.assertEqual(f.check(200, f.api("GET", shell_path))["state"], "closing")
        f.force_due(closing)
        retry = f.poll()
        f.check(200, f.ack(retry, "closed"))
        view = f.check(200, f.api("GET", shell_path))
        self.assertEqual((view["state"], view["cwd"]), ("closed", ""))

    def test_queued_metadata_freezes_on_first_lease_and_survives_recovery(self):
        f = self.f
        box = f.box()
        path = f.root + "/environments/" + box
        f.submit(box)
        first = f.poll()
        f.check(200, f.ack(first, "running"))
        queued = f.submit(box)
        self.assertEqual(queued["state"], "waiting")
        f.check(200, f.api("PATCH", path + "/metadata", {"team": "at-dispatch"}))
        f.check(200, f.ack(first))
        task = f.wait(f.poll)
        self.assertEqual(task["operation"], queued["operation_id"])
        self.assertEqual(task["spec"]["metadata"], {"team": "at-dispatch"})
        f.check(200, f.api("PATCH", path + "/metadata", {"team": "after-dispatch"}))
        f.check(200, f.ack(task, "running"))
        self.assertEqual(f.get("/operations/" + queued["operation_id"])["sandbox_metadata"], {"team": "at-dispatch"})
        f.force_due(task)
        retry = f.poll()
        self.assertEqual(retry["spec"]["metadata"], {"team": "at-dispatch"})
        f.check(200, f.ack(retry))
        self.assertEqual(f.get("/operations/" + queued["operation_id"])["sandbox_metadata"], {"team": "at-dispatch"})
        self.assertEqual(f.get("/environments/" + box)["metadata"], {"team": "after-dispatch"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
