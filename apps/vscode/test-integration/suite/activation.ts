import * as assert from "node:assert/strict";

import * as vscode from "vscode";

import { EXTENSION_ID } from "./context";
import type { Context } from "./context";

interface Manifest {
  contributes: {
    commands: { command: string }[];
    views: Record<string, { id: string }[]>;
  };
  engines: { vscode: string };
}

export function registerActivationTests(ctx: Context): void {
  it("reports the editor and runtime versions", () => {
    const { versions } = process;
    console.log(
      `      VS Code ${vscode.version} (Electron ${versions.electron ?? "?"}, Node ${versions.node}, ` +
        `Chrome ${versions.chrome ?? "?"}) on ${process.platform}-${process.arch}`,
    );
    assert.ok(versions.electron, "the extension host should run in Electron");
  });

  it("activates", () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.equal(extension?.isActive, true);
  });

  it("runs the installed package, not the source tree", () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.match(extension?.extensionUri.fsPath ?? "", /insights-vscode-it-.*extensions/);
  });

  it("registers every contributed command", async () => {
    const manifest = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as Manifest;
    const contributed = manifest.contributes.commands.map((command) => command.command);
    assert.deepEqual(contributed.length, 5);
    const registered = new Set(await vscode.commands.getCommands(true));
    for (const command of [...contributed, "insightsForGitLab.openIssue"]) {
      assert.ok(registered.has(command), `${command} is not registered`);
    }
  });

  it("contributes the Activity Bar issues view", () => {
    const manifest = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as Manifest;
    assert.deepEqual(
      manifest.contributes.views["insightsForGitLab"]?.map((view) => view.id),
      ["insightsForGitLab.issuesView"],
    );
  });

  it("shows the status bar item", () => {
    assert.match(ctx.api.statusText(), /Insights · /);
  });

  it("has node:sqlite in this extension host", async () => {
    const sqlite = await import("node:sqlite");
    const db = new sqlite.DatabaseSync(":memory:");
    const row = db.prepare("select sqlite_version() as version").get() as { version: string };
    db.close();
    console.log(`      node:sqlite works (SQLite ${row.version})`);
    assert.match(row.version, /^\d+\.\d+/);
  });
}
