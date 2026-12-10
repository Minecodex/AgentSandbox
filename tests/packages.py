"""Produce local, installable language packages. There are no registry writes."""

import json, os, subprocess, sys, zipfile, shutil, tempfile
from pathlib import Path
from datetime import datetime, timezone

root = Path(__file__).resolve().parents[1]
out = root / "artifacts/packages"
out.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(prefix="asb-sdk-package-") as tmp:
    tmp = Path(tmp)
    src = tmp / "python"
    shutil.copytree(
        root / "sdks/python",
        src,
        ignore=shutil.ignore_patterns("*.egg-info", "__pycache__", "build"),
    )
    subprocess.run(
        [
            sys.executable,
            "-m",
            "pip",
            "wheel",
            "--no-deps",
            "--no-build-isolation",
            "--no-index",
            "--disable-pip-version-check",
            "-w",
            str(out),
            str(src),
        ],
        check=True,
    )
    wheel = next(out.glob("agentsandbox-*.whl"))
    subprocess.run(
        [
            sys.executable,
            "-m",
            "pip",
            "install",
            "--no-index",
            "--no-deps",
            "--disable-pip-version-check",
            "--target",
            str(tmp / "installed"),
            str(wheel),
        ],
        check=True,
    )
    subprocess.run(
        [sys.executable, "-c", "from agentsandbox import SandboxClient,RunCommandOpts"],
        cwd=tmp,
        env={**os.environ, "PYTHONPATH": str(tmp / "installed")},
        check=True,
    )
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    subprocess.run(
        [npm, "pack", "--silent", "--pack-destination", str(out)],
        cwd=root / "sdks/node",
        check=True,
    )
    subprocess.run(
        [
            npm,
            "install",
            "--offline",
            "--no-audit",
            "--no-fund",
            "--ignore-scripts",
            "--prefix",
            str(tmp / "js"),
            str(next(out.glob("agentsandbox-sdk-*.tgz"))),
        ],
        check=True,
    )
    subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            'import { SandboxClient } from "@agentsandbox/sdk"; if(typeof SandboxClient!=="function")process.exit(1)',
        ],
        cwd=tmp / "js",
        check=True,
    )
module = "github.com/Minecodex/AgentSandbox/sdks/go"
version = "v0.1.0"
escaped = "".join("!" + c.lower() if c.isupper() else c for c in module)
proxy = out / "go-proxy" / escaped / "@v"
proxy.mkdir(parents=True, exist_ok=True)
(proxy / (version + ".mod")).write_bytes((root / "sdks/go/go.mod").read_bytes())
(proxy / (version + ".info")).write_text(
    json.dumps({"Version": version, "Time": datetime.now(timezone.utc).isoformat()})
)
(proxy / "list").write_text(version + "\n")
with zipfile.ZipFile(proxy / (version + ".zip"), "w", zipfile.ZIP_DEFLATED) as z:
    for p in sorted((root / "sdks/go").iterdir()):
        if p.is_file():
            z.write(p, module + "@" + version + "/" + p.name)
print("Local Python wheel, npm tarball and Go module proxy package created")
