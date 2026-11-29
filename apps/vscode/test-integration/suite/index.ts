import { readdirSync } from "node:fs";
import { join } from "node:path";

import type MochaClass from "mocha";
import * as mochaModule from "mocha";

// mocha 12 exports the class as `Mocha` (its bundled types only describe the default export).
const Mocha = (mochaModule as unknown as { Mocha: typeof MochaClass }).Mocha;

/** Entry point `@vscode/test-electron` calls inside the Extension Development Host. */
export function run(): Promise<void> {
  const mocha = new Mocha({ ui: "bdd", reporter: "spec", color: false, timeout: 90_000 });
  for (const file of readdirSync(__dirname).filter((name) => name.endsWith(".test.cjs"))) {
    mocha.addFile(join(__dirname, file));
  }
  return new Promise((resolve, reject) => {
    mocha.run((failures) => (failures > 0 ? reject(new Error(`${failures} integration tests failed.`)) : resolve()));
  });
}
