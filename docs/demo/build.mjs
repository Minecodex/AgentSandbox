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
const liveAssets=join(root,"../../web/assets");
await build({absWorkingDir:root,entryPoints:{live:"src/live/main.tsx"},outdir:liveAssets,bundle:true,format:"iife",platform:"browser",jsx:"automatic",target:"es2022",minify:true,legalComments:"inline",external:["./geist.woff2","./mono.woff2"],define:{"process.env.NODE_ENV":"'production'"}});
for(const name of ["heroui.css","geist.woff2","mono.woff2","THIRD_PARTY_NOTICES.txt"])await copyFile(join(root,"assets",name),join(liveAssets,name));
