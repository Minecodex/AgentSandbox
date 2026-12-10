"""A real private-CA WSS handshake is verified, never disabled for convenience."""
import asyncio,ssl,os,tempfile,ipaddress,logging
from pathlib import Path
from datetime import datetime,timedelta,timezone
from cryptography import x509
from cryptography.hazmat.primitives import serialization,hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID,ExtendedKeyUsageOID
from websockets.asyncio.server import serve
from agentsandbox.runtime import data_socket
async def main():
    logging.getLogger('websockets.server').setLevel(logging.CRITICAL)
    root=Path('artifacts/live');ca=x509.load_pem_x509_certificate((root/'ca.crt').read_bytes());ca_key=serialization.load_pem_private_key((root/'ca.key').read_bytes(),password=None)
    key=ec.generate_private_key(ec.SECP256R1());at=datetime.now(timezone.utc)
    cert=x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'runtime-data-test')])).issuer_name(ca.subject).public_key(key.public_key()).serial_number(x509.random_serial_number()).not_valid_before(at-timedelta(minutes=1)).not_valid_after(at+timedelta(hours=1)).add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]),False).add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]),False).sign(ca_key,hashes.SHA256())
    previous=os.environ.get('SANDBOX_CA_FILE')
    with tempfile.TemporaryDirectory(prefix='asb-wss-')as directory:
        directory=Path(directory);pem=directory/'server.pem';private=directory/'server.key';pem.write_bytes(cert.public_bytes(serialization.Encoding.PEM));private.write_bytes(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()));context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.load_cert_chain(pem,private)
        async def echo(socket):
            async for data in socket:await socket.send(data)
        async with serve(echo,'127.0.0.1',0,ssl=context)as server:
            url='wss://127.0.0.1:'+str(server.sockets[0].getsockname()[1]);os.environ['SANDBOX_CA_FILE']=str(root/'ca.crt')
            socket=await data_socket(url);await socket.send(b'private-ca');assert await socket.recv()==b'private-ca';await socket.close()
            os.environ.pop('SANDBOX_CA_FILE',None)
            try:await data_socket(url)
            except ssl.SSLCertVerificationError:pass
            else:raise AssertionError('untrusted private CA was accepted')
    if previous is None:os.environ.pop('SANDBOX_CA_FILE',None)
    else:os.environ['SANDBOX_CA_FILE']=previous
    print('PASS real WSS private CA, host verification and refusal without trusted CA')
asyncio.run(main())
