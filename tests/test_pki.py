"""Issue ephemeral test certificates with exact endpoint identities."""

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys, hashlib

root = Path(sys.argv[1])
at = datetime.now(timezone.utc)


def issue(name, authority, key=None, cert=None):
    k = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    b = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(cert.subject if cert else subject)
        .public_key(k.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(at - timedelta(minutes=3))
        .not_valid_after(at + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=authority, path_length=None), True)
    )
    if not authority:
        b = b.add_extension(
            x509.SubjectAlternativeName([x509.DNSName(name)]), False
        ).add_extension(
            x509.ExtendedKeyUsage(
                [
                    (
                        ExtendedKeyUsageOID.SERVER_AUTH
                        if name == "api"
                        else ExtendedKeyUsageOID.CLIENT_AUTH
                    )
                ]
            ),
            False,
        )
    c = b.sign(key or k, hashes.SHA256())
    (root / (name + ".crt")).write_bytes(c.public_bytes(serialization.Encoding.PEM))
    (root / (name + ".key")).write_bytes(
        k.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    return k, c


key, ca = issue("ca", True)
issue("api", False, key, ca)
for name in sys.argv[2:]:
    _, leaf = issue(name, False, key, ca)
    (root / (name + ".fingerprint")).write_text(
        hashlib.sha256(leaf.public_bytes(serialization.Encoding.DER)).hexdigest()
    )
