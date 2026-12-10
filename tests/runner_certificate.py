"""Issue a disposable Runner leaf using only the test deployment's issuer."""

from pathlib import Path
from datetime import datetime, timedelta, timezone
import sys
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID

root = Path(sys.argv[1])
ca = x509.load_pem_x509_certificate((root / "ca.crt").read_bytes())
signer = serialization.load_pem_private_key((root / "ca.key").read_bytes(), None)
key = ec.generate_private_key(ec.SECP256R1())
now = datetime.now(timezone.utc)
cert = (
    x509.CertificateBuilder()
    .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, sys.argv[2])]))
    .issuer_name(ca.subject)
    .public_key(key.public_key())
    .serial_number(x509.random_serial_number())
    .not_valid_before(now - timedelta(minutes=1))
    .not_valid_after(now + timedelta(hours=2))
    .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.CLIENT_AUTH]), False)
    .sign(signer, hashes.SHA256())
)
(root / "runner.crt").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
(root / "runner.key").write_bytes(
    key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
)
(root / "runner.fingerprint").write_text(cert.fingerprint(hashes.SHA256()).hex())
(root / "ca.key").unlink()
