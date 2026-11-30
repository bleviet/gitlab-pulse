// Bundles the extension host code and copies what the extension loads at run time:
//   dist/extension.cjs   esbuild bundle (core and `yaml` inlined; `vscode` is provided by the editor)
//   webview/             packages/ui/dist-vscode, the SPA the webview shows
//   template-rules/      packages/core/templates/rules/default.yaml, the rules a new profile starts with
//   media/icon.png       the marketplace and panel icon
// `node:sqlite` stays external and is imported on demand (see src/localSession.ts).
import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..", "..");

await build({
  entryPoints: [join(root, "src/extension.ts")],
  outfile: join(root, "dist/extension.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  minify: true,
  external: ["vscode", "node:sqlite"],
  tsconfig: join(root, "tsconfig.build.json"),
  logLevel: "info",
});

const copies = [
  [join(repo, "packages/ui/dist-vscode"), join(root, "webview")],
  [join(repo, "packages/core/templates/rules"), join(root, "template-rules")],
];
for (const [from, to] of copies) {
  await rm(to, { recursive: true, force: true });
  await cp(from, to, { recursive: true });
}
await mkdir(join(root, "media"), { recursive: true });
await cp(join(repo, "packages/ui/public/static/apple-touch-icon.png"), join(root, "media/icon.png"));
