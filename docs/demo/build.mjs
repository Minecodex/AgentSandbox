import { copyFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const { build } = await import("esbuild");
await build({
  absWorkingDir: root,
  entryPoints: { sandbox: "src/main.tsx" },
  outdir: "assets",
  bundle: true,
  format: "iife",
  platform: "browser",
  jsx: "automatic",
  tsconfigRaw: { compilerOptions: {} },
  target: "es2022",
  minify: true,
  legalComments: "inline",
  external: ["./geist.woff2", "./mono.woff2"],
  define: { "process.env.NODE_ENV": '"production"' },
});
execFileSync(
  process.execPath,
  [
    join(root, "node_modules/@tailwindcss/cli/dist/index.mjs"),
    "-i",
    "src/heroui.css",
    "-o",
    "assets/heroui.css",
    "--minify",
  ],
  { cwd: root, stdio: "inherit" },
);
for (const [pkg, source, destination] of [
  ["@fontsource-variable/geist", "geist-latin-wght-normal.woff2", "geist.woff2"],
  ["@fontsource/ibm-plex-mono", "ibm-plex-mono-latin-400-normal.woff2", "mono.woff2"],
]) {
  await copyFile(join(root, "node_modules", pkg, "files", source), join(root, "assets", destination));
}
