from pathlib import Path
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    PrivateFormat,
    PublicFormat,
    NoEncryption,
)
import sys

path = Path(sys.argv[1])
for name in ("fixture_host", "fixture_client"):
    key = Ed25519PrivateKey.generate()
    (path / name).write_bytes(
        key.private_bytes(Encoding.PEM, PrivateFormat.OpenSSH, NoEncryption())
    )
    (path / (name + ".pub")).write_bytes(
        key.public_key().public_bytes(Encoding.OpenSSH, PublicFormat.OpenSSH) + b"\n"
    )
(path / "known_hosts").write_bytes(
    b"[127.0.0.1]:2222 " + (path / "fixture_host.pub").read_bytes()
)
