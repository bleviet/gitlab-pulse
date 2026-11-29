// Copies the shipped template rules (app/config/rules) to src-tauri/resources/rules,
// the directory tauri.conf.json bundles as a resource. Runs before `dev` and `build`.
import { cp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "src-tauri/resources/rules");

await rm(target, { recursive: true, force: true });
await cp(join(root, "../../app/config/rules"), target, { recursive: true });
