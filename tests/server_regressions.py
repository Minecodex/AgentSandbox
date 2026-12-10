"""Exercise retention, queue ordering, runtime admission and old delivery through real APIs."""

import hashlib
import http.client
import json
import socket
import ssl
import subprocess
import tempfile
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

run = json.loads(Path("artifacts/live/run.json").read_text())
project = "regression-" + uuid.uuid4().hex[:12]
manager_id = project
base = run["url"]
internal = subprocess.check_output(
    ["docker", "port", run["prefix"] + "-api", "8443/tcp"], text=True
).strip()
port = int(internal.rsplit(":", 1)[1])


def sql(statement):
    return subprocess.check_output(
        [
            "docker",
            "exec",
            "-i",
            run["prefix"] + "-db",
            "psql",
            "-U",
            "asb",
            "-Atq",
            "-v",
            "ON_ERROR_STOP=1",
        ],
        input=statement,
        text=True,
    ).strip()


def api(method, path, body=None, key=None):
    headers = {
        "Authorization": "Bearer " + run["admin"],
        "Content-Type": "application/json",
    }
    if key:
        headers["Idempotency-Key"] = key
    req = Request(
        base + path,
        method=method,
        headers=headers,
        data=None if body is None else json.dumps(body).encode(),
    )
    try:
        with urlopen(req, timeout=10) as res:
            return res.status, json.load(res)
    except HTTPError as e:
        return e.code, json.load(e)


def wait(check):
    end = time.monotonic() + 12
    while time.monotonic() < end:
        value = check()
        if value:
            return value
        time.sleep(0.15)
    raise AssertionError("Expected durable state transition")


with tempfile.TemporaryDirectory(prefix="agentsandbox-regression-") as tmp:
    tmp = Path(tmp)
    issuer = Path("artifacts/live")
    ca = x509.load_pem_x509_certificate((issuer / "ca.crt").read_bytes())
    cakey = serialization.load_pem_private_key((issuer / "ca.key").read_bytes(), None)
    key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, manager_id)]))
        .issuer_name(ca.subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(hours=1))
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.CLIENT_AUTH]), False)
        .sign(cakey, hashes.SHA256())
    )
    (tmp / "client.crt").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (tmp / "client.key").write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    context = ssl.create_default_context(cafile=str(issuer / "ca.crt"))
    context.load_cert_chain(str(tmp / "client.crt"), str(tmp / "client.key"))

    def internal_api(path, payload, method="POST"):
        conn = http.client.HTTPConnection("api", port, timeout=10)
        conn.sock = context.wrap_socket(
            socket.create_connection(("127.0.0.1", port), timeout=10),
            server_hostname="api",
        )
        try:
            body = (
                payload if isinstance(payload, bytes) else json.dumps(payload).encode()
            )
            conn.request(
                method,
                "/internal/managers/" + manager_id + path,
                body=body,
                headers={"Content-Type": "application/json"},
            )
            res = conn.getresponse()
            content = res.read()
            return res.status, json.loads(content) if content else None
        finally:
            conn.close()

    registration = dict(
        id=manager_id,
        name="Regression fixture",
        kind="kubernetes",
        fingerprint=cert.fingerprint(hashes.SHA256()).hex(),
    )
    assert api("POST", "/admin/managers", registration)[0] == 200
    report = dict(
        manager_revision=1,
        runtimes=["kubernetes", "gvisor"],
        capacity={"cpu": 2, "memory_gib": 2, "disk_gib": 10},
        capabilities={"files": True, "interrupt": True},
        nodes=[
            {
                "metrics": {},
                "id": "verified-node",
                "verified_runtimes": ["gvisor"],
                "schedulable": True,
            },
            {
                "id": "unverified-node",
                "verified_runtimes": [],
                "schedulable": True,
                "metrics": {},
            },
        ],
    )
    assert internal_api("/poll", report)[0] == 200
    assert (
        api(
            "POST",
            "/admin/projects",
            dict(
                id=project,
                name=project,
                config=dict(
                    manager_ids=[manager_id], default_manager_id=manager_id, parallel=4
                ),
            ),
        )[0]
        == 200
    )
    root = "/projects/" + project
    try:
        # A per-manager probe cannot authorize an untested node.
        spec = dict(
            mode="create",
            runtime="gvisor",
            node_id="unverified-node",
            artifact={"kind": "image", "ref": "fixture"},
        )
        assert (
            api(
                "POST",
                root + "/environments",
                {"name": "unverified", "environment": spec},
                "node-bad",
            )[0]
            == 422
        )
        spec.pop("node_id")
        status, box = api(
            "POST",
            root + "/environments",
            {"name": "verified", "environment": spec},
            "node-good",
        )
        assert status == 202
        allowed = json.loads(
            sql(
                "SELECT spec->'verified_node_ids' FROM asb_env WHERE id='"
                + box["sandbox_id"]
                + "'"
            )
        )
        assert allowed == ["verified-node"], allowed
        sql(
            "UPDATE asb_tasks SET done=true WHERE env='"
            + box["sandbox_id"]
            + "'; UPDATE asb_env SET state='terminated' WHERE id='"
            + box["sandbox_id"]
            + "';"
        )

        # Direct test rows never refer to a physical container. The real Worker runs queue transitions.
        sql(f"""
        INSERT INTO asb_sessions(project,id) VALUES('{project}','old'),('{project}','queue');
        INSERT INTO asb_env(id,project,manager,revision,spec,name,key,signature,native,state,expires)
        SELECT '{project}-'||id,'{project}','{manager_id}',1,
          '{{"mode":"attach","runtime":"local","workspace_key":"shared-directory","network":{{"mode":"inherit"}}}}',
          id,id,id,id,'running',now()+interval '1 hour' FROM (VALUES('a'),('b')) f(id);
        INSERT INTO asb_ops(id,attempt,project,session,env,key,signature,request,labels,trace,state,deadline,terminal_at,background,required_evidence)
        VALUES ('{project}-expired','{project}-attempt1','{project}','old','{project}-a','old-key','sig',
          '{{"call":{{"type":"exec","argv":["true"],"labels":[]}}}}','[]','{{}}','succeeded',now(),now(),false,'[]'),
        ('{project}-unknown','{project}-attempt2','{project}','queue','{project}-a','unknown-key','sig',
          '{{"call":{{"type":"exec","argv":["true"]}}}}','[]','{{}}','unknown',now()+interval '1 minute',NULL,false,'[]'),
        ('{project}-waiting','{project}-attempt3','{project}','queue','{project}-b','queue-key','sig',
          '{{"call":{{"type":"exec","argv":["true"]}}}}','[]','{{}}','waiting',now()+interval '1 minute',NULL,false,'[]'),
        ('{project}-timeout','{project}-attempt4','{project}','queue','{project}-b','timeout-key','sig',
          '{{"call":{{"type":"exec","argv":["true"]}}}}','[]','{{}}','waiting',now()-interval '1 second',NULL,false,'[]');
        INSERT INTO asb_files(id,op,path,required) VALUES('{project}-file','{project}-timeout','not-created.txt',true);
        """)
        wait(
            lambda: sql(f"SELECT state FROM asb_ops WHERE id='{project}-timeout'")
            == "timedOut"
        )
        assert (
            sql(f"SELECT state||'/'||reason FROM asb_files WHERE id='{project}-file'")
            == "failed/queue_timed_out"
        )
        time.sleep(0.8)
        assert (
            sql(f"SELECT state FROM asb_ops WHERE id='{project}-waiting'") == "waiting"
        )
        assert (
            sql(
                f"SELECT count(*) FROM asb_tasks WHERE op='{project}-waiting' AND kind='run'"
            )
            == "0"
        )
        sql(
            f"UPDATE asb_ops SET state='succeeded',terminal_at=now() WHERE id='{project}-unknown';"
        )
        wait(
            lambda: sql(f"SELECT state FROM asb_ops WHERE id='{project}-waiting'")
            == "provisioning"
        )
        sql(
            f"UPDATE asb_tasks SET done=true WHERE op='{project}-waiting'; UPDATE asb_ops SET state='succeeded',terminal_at=now() WHERE id='{project}-waiting';"
        )

        # Even a rejected fresh request must never make the expired generation visible.
        subprocess.run(
            ["docker", "pause", run["prefix"] + "-worker"],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        try:
            sql(
                f"UPDATE asb_sessions SET touched=now()-interval '8 days' WHERE project='{project}' AND id='old';"
            )
            path = root + "/operations/" + project + "-expired"
            assert api("GET", path)[0] == 404
            status, rejected = api(
                "POST",
                root + "/operations",
                dict(
                    session_id="old",
                    environment={"mode": "connect", "sandbox_id": "does-not-exist"},
                    call={"type": "exec", "argv": ["true"]},
                ),
                "fresh-key",
            )
            assert status == 404 and rejected["request_id"]
            assert api("GET", path)[0] == 404
            assert (
                sql(f"SELECT count(*) FROM asb_ops WHERE id='{project}-expired'") == "0"
            )
        finally:
            subprocess.run(
                ["docker", "unpause", run["prefix"] + "-worker"],
                check=True,
                stdout=subprocess.DEVNULL,
            )

        # Delivery retains its original revision and can finish after a safe configuration change.
        data = b"retained across manager revision"
        sha = hashlib.sha256(data).hexdigest()
        sql(f"""
        UPDATE asb_env SET state='terminated' WHERE project='{project}';
        INSERT INTO asb_files(id,op,path,required,state,size,sha)
        VALUES('{project}-upload','{project}-unknown','retained.txt',true,'staged',{len(data)},'{sha}');
        INSERT INTO asb_tasks(id,env,manager,op,kind)
        VALUES('upload/{project}-unknown','{project}-a','{manager_id}','{project}-unknown','upload');
        """)
        assert (
            api(
                "POST",
                "/admin/managers",
                {**registration, "config": {"probe_image": "probe:v2"}},
            )[0]
            == 200
        )
        status, tasks = internal_api(
            "/poll", {"lane": "delivery", "manager_revision": 2}
        )
        task = tasks["task"]
        while task and task["kind"] == "purge":
            assert task["revision"] == 1
            assert (
                internal_api(
                    "/tasks/" + task["task_id"].replace("/", "%2F"),
                    {
                        "generation": task["generation"],
                        "result": {"state": "purged", "native": task["native"]},
                    },
                )[0]
                == 200
            )
            status, tasks = internal_api(
                "/poll", {"lane": "delivery", "manager_revision": 2}
            )
            task = tasks["task"]
        assert (
            status == 200
            and task
            and task["revision"] == 1
            and task["kind"] == "upload"
        ), tasks
        assert (
            internal_api(f"/outputs/{project}-unknown/{project}-upload", data, "PUT")[0]
            == 200
        )
        assert (
            internal_api(
                "/tasks/" + task["task_id"].replace("/", "%2F"),
                {
                    "generation": task["generation"] - 1,
                    "result": {"state": "uploaded", "native": "a"},
                },
            )[0]
            == 409
        )
        assert (
            internal_api(
                "/tasks/" + task["task_id"].replace("/", "%2F"),
                {
                    "generation": task["generation"],
                    "result": {"state": "uploaded", "native": "a"},
                },
            )[0]
            == 200
        )
        req = Request(
            base
            + root
            + f"/operations/{project}-unknown/outputs/{project}-upload/content",
            headers={"Authorization": "Bearer " + run["admin"]},
        )
        with urlopen(req, timeout=10) as res:
            assert res.read() == data
        print(
            "Real Server/Worker verified session expiry, shared-directory fencing, settled queue outputs, node proofs and delivery across revisions"
        )
    finally:
        # Physical test objects are absent. Leave normal retention to clean the isolated fixture's history.
        sql(
            f"""UPDATE asb_tasks SET done=true WHERE manager='{manager_id}';
                UPDATE asb_env SET state='terminated' WHERE project='{project}';
                UPDATE asb_managers SET enabled=false,report=report||'{{"nodes":[]}}'::jsonb WHERE id='{manager_id}';"""
        )
