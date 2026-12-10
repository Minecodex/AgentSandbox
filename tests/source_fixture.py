"""Create only the dedicated, credential-free SDK Git fixture."""

import json
import subprocess
from pathlib import Path

root = Path("artifacts/source-fixture").resolve()
root.mkdir(parents=True, exist_ok=True)


def git(*args):
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()


if not (root / ".git").exists():
    git("init", "-q")
    git("config", "core.autocrlf", "false")
    (root / "run.sh").write_bytes(b"#!/bin/sh\nprintf SDK-SOURCE\n")
    (root / "readme.txt").write_text("source fixture\n", encoding="utf8")
    git("add", "run.sh", "readme.txt")
    git("update-index", "--chmod=+x", "run.sh")
    git(
        "-c",
        "user.name=SDK Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "-qm",
        "Executable source fixture",
    )
print(json.dumps({"directory": str(root), "commit": git("rev-parse", "HEAD")}))
