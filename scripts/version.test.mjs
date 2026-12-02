import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { findMismatches, main, parseTag, targets } from "./version.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const quiet = { log: () => undefined, error: () => undefined };

describe("parseTag", () => {
  it("maps a tag to the package, MSI and tag forms", () => {
    assert.deepEqual(parseTag("v2026.01"), { tag: "v2026.01", version: "2026.1.0", msiVersion: "26.1.0" });
    assert.deepEqual(parseTag("v2026.12"), { tag: "v2026.12", version: "2026.12.0", msiVersion: "26.12.0" });
    assert.equal(parseTag("v2027.01").version, "2027.1.0");
  });

  it("accepts a bare year.number only when asked", () => {
    assert.equal(parseTag("2026.02", { allowBare: true }).tag, "v2026.02");
    assert.throws(() => parseTag("2026.02"), /Invalid release tag/);
  });

  it("rejects malformed tags", () => {
    for (const bad of ["v2026.1", "v2026.001", "v26.01", "v2026.00", "v1999.01", "v2256.01", "2026.01.0", "v2026.01-rc1", "desktop-v0.1.0", ""]) {
      assert.throws(() => parseTag(bad), /Invalid release tag/, bad);
    }
  });
});

describe("repository files", () => {
  it("agree with each other on the current version", () => {
    const { version } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    const [year, number] = version.split(".");
    const forms = parseTag(`v${year}.${number.padStart(2, "0")}`);
    assert.deepEqual(findMismatches(repoRoot, forms), []);
  });
});

describe("set and check", () => {
  let work;

  before(() => {
    work = mkdtempSync(join(tmpdir(), "insights-version-"));
    for (const target of targets(repoRoot)) {
      mkdirSync(dirname(join(work, target.file)), { recursive: true });
      cpSync(join(repoRoot, target.file), join(work, target.file));
    }
  });

  after(() => rmSync(work, { recursive: true, force: true }));

  it("rewrites every file and check then passes", () => {
    assert.equal(main(["set", "2031.12"], work, quiet), 0);
    assert.equal(main(["check", "v2031.12"], work, quiet), 0);
    assert.equal(main(["check", "v2031.11"], work, quiet), 1);
    const config = JSON.parse(readFileSync(join(work, "apps/desktop/src-tauri/tauri.conf.json"), "utf8"));
    assert.equal(config.version, "2031.12.0");
    assert.equal(config.bundle.windows.wix.version, "31.12.0");
    const lock = JSON.parse(readFileSync(join(work, "package-lock.json"), "utf8"));
    assert.equal(lock.packages["apps/server"].version, "2031.12.0");
    assert.equal(lock.packages["apps/server"].dependencies["@insights-for-gitlab/core"], "^2031.12.0");
  });

  it("detects a file that was left behind", () => {
    main(["set", "2032.01"], work, quiet);
    const path = join(work, "apps/desktop/src-tauri/Cargo.toml");
    writeFileSync(path, readFileSync(path, "utf8").replace('version = "2032.1.0"', 'version = "2031.12.0"'));
    assert.equal(main(["check", "v2032.01"], work, quiet), 1);
    assert.deepEqual(findMismatches(work, parseTag("v2032.01")), ["apps/desktop/src-tauri/Cargo.toml: has 2031.12.0, expected 2032.1.0"]);
  });

  it("handles files checked out with CRLF line endings (Windows)", () => {
    for (const target of targets(work)) {
      const path = join(work, target.file);
      writeFileSync(path, readFileSync(path, "utf8").replace(/\r?\n/g, "\r\n"));
    }
    assert.equal(main(["set", "2033.03"], work, quiet), 0);
    assert.equal(main(["check", "v2033.03"], work, quiet), 0);
    assert.match(readFileSync(join(work, "apps/desktop/src-tauri/Cargo.toml"), "utf8"), /version = "2033\.3\.0"\r\n/);
  });

  it("rejects an invalid tag and unknown commands", () => {
    assert.equal(main(["check", "v2032.1"], work, quiet), 1);
    assert.equal(main(["set", "nonsense"], work, quiet), 1);
    assert.equal(main(["publish"], work, quiet), 2);
  });
});
