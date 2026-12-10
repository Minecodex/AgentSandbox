import base64
import hashlib
import os
import pathlib
import subprocess
import tempfile


def capture(spec):
    def git(cwd, *args):
        return subprocess.check_output(
            ["git", "-C", str(cwd), *args], stderr=subprocess.PIPE
        )

    def bundle(directory, paths, read, modes):
        files = []
        total = 0
        for name in sorted(set(paths)):
            if not name or any(p in ("", ".", "..") for p in name.split("/")):
                raise ValueError("Invalid source path")
            raw = read(name)
            total += len(raw)
            if total > 16 * 1024 * 1024 or len(files) >= 2048:
                raise ValueError("Source manifest too large")
            files.append(
                dict(
                    path=name,
                    mode=modes(name),
                    base64=base64.b64encode(raw).decode(),
                    sha256=hashlib.sha256(raw).hexdigest(),
                )
            )
        return {
            "files": files,
            "base_commit": git(directory, "rev-parse", "HEAD").decode().strip(),
        }

    def git_modes(directory, *args):
        result = {}
        for row in git(directory, *args).decode().split("\0"):
            if not row:
                continue
            header, name = row.split("\t", 1)
            mode = header.split(" ", 1)[0]
            if mode not in ("100644", "100755"):
                raise ValueError("Unsupported Git entry")
            result[name] = int(mode, 8) & 0o777
        return result

    if spec["kind"] == "worktree":
        root = pathlib.Path(spec["directory"]).resolve(strict=True)
        modes = git_modes(root, "ls-files", "--stage", "-z")
        tracked = list(modes)
        untracked = set(
            git(root, "ls-files", "--others", "--exclude-standard", "-z")
            .decode()
            .split("\0")
        )
        chosen = spec.get("include_untracked", [])
        if not set(chosen) <= untracked:
            raise ValueError("Select existing untracked files explicitly")

        def read(name):
            path = root / name
            if path.is_symlink() or not path.resolve().is_relative_to(root):
                raise ValueError("Unsupported source link")
            return path.read_bytes()

        return bundle(
            root,
            [n for n in [*tracked, *chosen] if n and (root / n).is_file()],
            read,
            lambda n: (
                modes.get(n, 0o644)
                if os.name == "nt"
                else (root / n).stat().st_mode & 0o777
            ),
        )
    commit = spec["commit"]
    if len(commit) not in (40, 64) or any(c not in "0123456789abcdef" for c in commit):
        raise ValueError("A full commit hash is required")
    with tempfile.TemporaryDirectory() as temp:
        subprocess.run(
            ["git", "clone", "--no-checkout", "--", spec["repository"], temp],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        modes = git_modes(temp, "ls-tree", "-r", "-z", commit)
        data = bundle(
            temp,
            list(modes),
            lambda n: git(temp, "show", commit + ":" + n),
            lambda n: modes[n],
        )
        data["base_commit"] = commit
        return data
