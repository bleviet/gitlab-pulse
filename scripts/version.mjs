#!/usr/bin/env node
// Release versioning for every variant.
//
//   node scripts/version.mjs set 2026.02      write the version into all files
//   node scripts/version.mjs check v2026.01   verify the release tag against all files
//
// A release tag is vYYYY.NN (NN is two digits and starts at 01 each year).
// Package files carry the semver form YYYY.N.0 (no leading zeros; this is also
// a valid PEP 440 version). The Windows MSI caps the major version at 255, so
// its version is set separately as YY.N.0 (bundle.windows.wix.version).

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TAG_PATTERN = /^v(\d{4})\.(\d{2})$/;
const MSI_MAJOR_MAX = 255;

/** Parses `v2026.01` (or `2026.01` when `allowBare`) into its version forms. */
export function parseTag(input, { allowBare = false } = {}) {
  const text = allowBare ? input.replace(/^v?/, "v") : input;
  const match = TAG_PATTERN.exec(text);
  if (!match) throw new Error(`Invalid release tag "${input}": expected vYYYY.NN, e.g. v2026.01.`);
  const year = Number(match[1]);
  const number = Number(match[2]);
  if (year < 2000) throw new Error(`Invalid release tag "${input}": the year must be 2000 or later.`);
  if (number < 1) throw new Error(`Invalid release tag "${input}": NN starts at 01.`);
  const msiMajor = year - 2000;
  if (msiMajor > MSI_MAJOR_MAX) {
    throw new Error(`Invalid release tag "${input}": the MSI major version ${msiMajor} exceeds ${MSI_MAJOR_MAX}.`);
  }
  return {
    tag: `v${match[1]}.${match[2]}`,
    version: `${year}.${number}.0`,
    msiVersion: `${msiMajor}.${number}.0`,
  };
}

const VERSION_LINE = /^(  "version": ")([^"]*)(")/m;
const INTERNAL_RANGE = /("@gitlab-pulse\/[\w-]+": "\^)([^"]*)(")/g;

/** Workspace directories from the root package.json globs (`packages/*`, `apps/*`). */
export function workspaceDirs(root) {
  const { workspaces } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  return workspaces.flatMap((glob) => {
    const parent = glob.replace(/\/\*$/, "");
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(root, parent, entry.name, "package.json")))
      .map((entry) => `${parent}/${entry.name}`)
      .sort();
  });
}

function packageJsonRules() {
  return [
    { pattern: VERSION_LINE, value: "version" },
    { pattern: INTERNAL_RANGE, value: "version", min: 0 },
  ];
}

/**
 * Every file that carries the release version. Each rule is a regex whose
 * second group is the version; `value` names the form it must hold.
 */
export function targets(root) {
  const dirs = workspaceDirs(root);
  return [
    { file: "package.json", rules: packageJsonRules() },
    ...dirs.map((dir) => ({ file: `${dir}/package.json`, rules: packageJsonRules() })),
    {
      file: "package-lock.json",
      rules: [
        { pattern: VERSION_LINE, value: "version" },
        { pattern: /("": \{\r?\n\s+"name": "[^"]+",\r?\n\s+"version": ")([^"]*)(")/, value: "version" },
        {
          pattern: /("(?:apps|packages)\/[\w-]+": \{\r?\n\s+"name": "@gitlab-pulse\/[\w-]+",\r?\n\s+"version": ")([^"]*)(")/g,
          value: "version",
          min: dirs.length,
        },
        { pattern: INTERNAL_RANGE, value: "version" },
      ],
    },
    {
      file: "apps/desktop/src-tauri/tauri.conf.json",
      rules: [
        { pattern: VERSION_LINE, value: "version" },
        { pattern: /("wix": \{\s*"version": ")([^"]*)(")/, value: "msiVersion" },
      ],
    },
    { file: "apps/desktop/src-tauri/Cargo.toml", rules: [{ pattern: /(\[package\]\r?\n(?:(?!\[)[^\n]*\n)*?version = ")([^"]*)(")/, value: "version" }] },
    { file: "apps/desktop/src-tauri/Cargo.lock", rules: [{ pattern: /(name = "gitlab-pulse-desktop"\r?\nversion = ")([^"]*)(")/, value: "version" }] },
    { file: "pyproject.toml", rules: [{ pattern: /(\[project\]\r?\n(?:(?!\[)[^\n]*\n)*?version = ")([^"]*)(")/, value: "version" }] },
    { file: "uv.lock", rules: [{ pattern: /(name = "gitlab-pulse"\r?\nversion = ")([^"]*)(")/, value: "version" }] },
    { file: "app/dashboard/service.py", rules: [{ pattern: /(except PackageNotFoundError:\r?\n        return ")([^"]*)(")/, value: "version" }] },
    { file: "app/dashboard/schemas.py", rules: [{ pattern: /(    version: str = ")([^"]*)(")/, value: "version" }] },
    { file: "app/dashboard/server.py", rules: [{ pattern: /(FastAPI\(\s*title="GitLab Pulse API",\s*version=")([^"]*)(")/, value: "version" }] },
  ];
}

function globalPattern(pattern) {
  return pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`);
}

/** Lists every place whose version differs from the one expected for the tag. */
export function findMismatches(root, forms) {
  const problems = [];
  for (const target of targets(root)) {
    const text = readFileSync(join(root, target.file), "utf8");
    for (const rule of target.rules) {
      const matches = [...text.matchAll(globalPattern(rule.pattern))];
      const min = rule.min ?? 1;
      if (matches.length < min) {
        problems.push(`${target.file}: found ${matches.length} version fields, expected at least ${min}`);
      }
      for (const match of matches) {
        if (match[2] !== forms[rule.value]) {
          problems.push(`${target.file}: has ${match[2]}, expected ${forms[rule.value]}`);
        }
      }
    }
  }
  return problems;
}

/** Writes the version forms into every file. */
export function applyVersion(root, forms) {
  for (const target of targets(root)) {
    const path = join(root, target.file);
    let text = readFileSync(path, "utf8");
    for (const rule of target.rules) {
      text = text.replace(globalPattern(rule.pattern), (_all, head, _old, tail) => `${head}${forms[rule.value]}${tail}`);
    }
    writeFileSync(path, text);
  }
}

/** Runs the command line. Returns the process exit code. */
export function main(argv, root, log = console) {
  const [command, argument] = argv;
  try {
    if (command === "set" && argument) {
      const forms = parseTag(argument, { allowBare: true });
      applyVersion(root, forms);
      const problems = findMismatches(root, forms);
      if (problems.length > 0) throw new Error(`Inconsistent after set:\n${problems.join("\n")}`);
      log.log(`Set ${forms.tag}: packages ${forms.version}, Windows MSI ${forms.msiVersion}.`);
      return 0;
    }
    if (command === "check" && argument) {
      const forms = parseTag(argument);
      const problems = findMismatches(root, forms);
      if (problems.length > 0) {
        log.error(`The files do not match ${forms.tag}:\n${problems.join("\n")}\nRun: node scripts/version.mjs set ${forms.tag}`);
        return 1;
      }
      log.log(`All files match ${forms.tag} (packages ${forms.version}, Windows MSI ${forms.msiVersion}).`);
      return 0;
    }
    log.error("Usage: node scripts/version.mjs set <YYYY.NN> | check <vYYYY.NN>");
    return 2;
  } catch (error) {
    log.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), resolve(dirname(fileURLToPath(import.meta.url)), ".."));
}
