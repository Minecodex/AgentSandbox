from pathlib import Path
import hashlib, json, os, sys, urllib.request

root = Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)
target = root / "go-linux.tgz"
name = "go1.25.0.linux-amd64.tar.gz"
if not target.exists():
    with urllib.request.urlopen(
        "https://go.dev/dl/?mode=json&include=all", timeout=40
    ) as res:
        digest = next(
            f["sha256"]
            for v in json.load(res)
            for f in v["files"]
            if f["filename"] == name
        )
    h = hashlib.sha256()
    part = root / "go-download.part"
    with urllib.request.urlopen(
        "https://dl.google.com/go/" + name, timeout=90
    ) as src, part.open("wb") as out:
        while chunk := src.read(256 * 1024):
            out.write(chunk)
            h.update(chunk)
    if h.hexdigest() != digest:
        raise ValueError("Go toolchain checksum mismatch")
    os.replace(part, target)
