// Packages the built extension into apps/vscode/insights-for-gitlab-<version>.vsix.
//
// vsce requires `name` to be a plain extension id, but the workspace is named
// `@insights-for-gitlab/vscode`. So the files that go into the .vsix are staged in
// `stage/` with a generated manifest, and vsce runs there. The bundle has no
// run-time dependencies, so the .vsix contains no node_modules.
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const stage = join(root, "stage");

const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const { scripts, dependencies, devDependencies, private: _private, type, ...publishable } = manifest;
const staged = { ...publishable, name: "insights-for-gitlab", main: "./dist/extension.cjs" };

await rm(stage, { recursive: true, force: true });
await mkdir(join(stage, "dist"), { recursive: true });
await cp(join(root, "dist/extension.cjs"), join(stage, "dist/extension.cjs"));
for (const dir of ["webview", "template-rules", "media"]) {
  await cp(join(root, dir), join(stage, dir), { recursive: true });
}
await cp(join(root, "README.md"), join(stage, "README.md"));
await cp(join(root, "../../LICENSE"), join(stage, "LICENSE"));
await cp(join(root, ".vscodeignore"), join(stage, ".vscodeignore"));
await writeFile(join(stage, "package.json"), `${JSON.stringify(staged, null, 2)}\n`);

const require = createRequire(import.meta.url);
const vsce = join(dirname(require.resolve("@vscode/vsce/package.json")), "vsce");
const out = join(root, `insights-for-gitlab-${manifest.version}.vsix`);
execFileSync(process.execPath, [vsce, "package", "--no-dependencies", "--out", out], {
  cwd: stage,
  stdio: "inherit",
});
console.log(`Wrote ${out}`);
