"""Cache the verified Node binary for bounded Linux Chromium acceptance."""

from pathlib import Path
import hashlib, urllib.request, sys, os

root = Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)
name = "node-v24.10.0-linux-x64.tar.xz"
base = "https://nodejs.org/dist/v24.10.0/"
out = root / name
if not out.exists():
    with urllib.request.urlopen(base + "SHASUMS256.txt", timeout=45) as res:
        sha = next(
            row.split()[0]
            for row in res.read().decode().splitlines()
            if row.split()[-1] == name
        )
    with urllib.request.urlopen(base + name, timeout=90) as res, (
        root / (name + ".part")
    ).open("wb") as f:
        h = hashlib.sha256()
        while buf := res.read(262144):
            f.write(buf)
            h.update(buf)
    if h.hexdigest() != sha:
        raise ValueError("Node checksum mismatch")
    os.replace(root / (name + ".part"), out)
print("Linux Node test archive available")
