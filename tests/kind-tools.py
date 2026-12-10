"""Fetch reference CLIs into the test cache, verifying each publisher's SHA-256."""

from pathlib import Path
import sys, hashlib, urllib.request, tarfile, io, os, subprocess

root = Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)


def fetch(url):
    with urllib.request.urlopen(
        urllib.request.Request(url, headers={"User-Agent": "AgentSandbox-acceptance"}),
        timeout=90,
    ) as res:
        return res.read()


def check(data, digest):
    if hashlib.sha256(data).hexdigest() != digest.strip().split()[0].lower():
        raise ValueError("Tool checksum mismatch")


windows = os.name == "nt"
kind = root / ("kind.exe" if windows else "kind")
asset = "kind-windows-amd64" if windows else "kind-linux-amd64"
if not kind.exists():
    url = "https://github.com/kubernetes-sigs/kind/releases/download/v0.32.0/" + asset
    try:
        binary = fetch(url)
        expected = fetch(url + ".sha256sum").decode()
    except Exception:
        subprocess.run(
            [
                "gh",
                "release",
                "download",
                "v0.32.0",
                "-R",
                "kubernetes-sigs/kind",
                "-p",
                asset,
                "-p",
                asset + ".sha256sum",
                "-D",
                str(root),
                "--clobber",
            ],
            check=True,
        )
        binary = (root / asset).read_bytes()
        expected = (root / (asset + ".sha256sum")).read_text()
    check(binary, expected)
    kind.write_bytes(binary)
    kind.chmod(0o755)
helm = root / "helm-linux"
if not helm.exists():
    url = "https://get.helm.sh/helm-v3.16.4-linux-amd64.tar.gz"
    blob = fetch(url)
    check(blob, fetch(url + ".sha256sum").decode())
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
        with tar.extractfile("linux-amd64/helm") as src:
            helm.write_bytes(src.read())
    helm.chmod(0o755)
print("Verified kind and Linux Helm tools")
