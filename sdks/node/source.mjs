import { execFileSync } from "node:child_process";
import { readFile, realpath, mkdtemp, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { createHash } from "node:crypto";
const git = (root, ...args) =>
  execFileSync("git", ["-C", root, ...args], {
    maxBuffer: 17 << 20,
    stdio: ["ignore", "pipe", "pipe"],
  });
const modes = (b) =>
  new Map(
    b
      .toString()
      .split("\0")
      .filter(Boolean)
      .map((row) => {
        const tab = row.indexOf("\t"),
          mode = row.slice(0, tab).split(" ")[0];
        if (!["100644", "100755"].includes(mode))
          throw Error("Unsupported Git entry");
        return [row.slice(tab + 1), parseInt(mode, 8) & 0o777];
      }),
  );
const names = (b) => b.toString().split("\0").filter(Boolean);
export async function capture(spec) {
  let root, temp, paths, commit, permissions;
  const chosen = spec.includeUntracked ?? spec.include_untracked ?? [];
  try {
    if (spec.kind === "worktree") {
      root = await realpath(spec.directory);
      commit = git(root, "rev-parse", "HEAD").toString().trim();
      const others = new Set(
        names(git(root, "ls-files", "--others", "--exclude-standard", "-z")),
      );
      if (chosen.some((n) => !others.has(n)))
        throw Error("Invalid untracked path");
      permissions = modes(git(root, "ls-files", "--stage", "-z"));
      paths = [...permissions.keys(), ...chosen];
    } else {
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(spec.commit))
        throw Error("Expected full commit");
      temp = await mkdtemp(resolve(tmpdir(), "asb-source-"));
      root = temp;
      git(root, "clone", "--no-checkout", "--", spec.repository, ".");
      commit = spec.commit;
      permissions = modes(git(root, "ls-tree", "-r", "-z", commit));
      paths = [...permissions.keys()];
    }
    let size = 0;
    const files = [];
    for (const path of [...new Set(paths)].sort()) {
      if (
        path.includes("\\") ||
        path.split("/").some((p) => !p || p === "." || p === "..")
      )
        throw Error("Invalid source path");
      let bytes,
        mode = permissions.get(path) ?? 0o644;
      if (temp) bytes = git(root, "show", commit + ":" + path);
      else {
        const full = resolve(root, path);
        const stat = await lstat(full).catch((e) => {
          if (e.code !== "ENOENT") throw e;
        });
        if (!stat) continue;
        const rel = relative(root, await realpath(full));
        if (
          !stat.isFile() ||
          isAbsolute(rel) ||
          rel === ".." ||
          rel.startsWith(".." + sep)
        )
          throw Error("Unsupported source link");
        if (process.platform !== "win32") mode = stat.mode & 0o777;
        bytes = await readFile(full);
      }
      size += bytes.length;
      if (files.length >= 2048 || size > 16 * 1024 * 1024)
        throw Error("Source limit exceeded");
      files.push({
        path,
        mode,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        base64: bytes.toString("base64"),
      });
    }
    return { base_commit: commit, files };
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}
