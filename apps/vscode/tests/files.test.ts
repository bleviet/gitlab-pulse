import { beforeEach, describe, expect, it } from "vitest";

import { saveTextFileWithDialog } from "../src/files";
import { dialog } from "./vscodeMock";

beforeEach(() => {
  dialog.chosen = undefined;
  dialog.options = undefined;
  dialog.written = [];
  dialog.folder = undefined;
});

describe("saveTextFileWithDialog", () => {
  it("writes the text where the user chose and offers the workspace folder first", async () => {
    dialog.folder = { path: "/work/repo" };
    dialog.chosen = { path: "/work/repo/rules/default.yaml" };

    expect(await saveTextFileWithDialog("default.yaml", "team: x\n")).toBe(true);

    expect(dialog.options?.defaultUri?.path).toBe("/work/repo/default.yaml");
    expect(dialog.options?.filters).toEqual({ YAML: ["yaml"], "All files": ["*"] });
    expect(dialog.written).toEqual([{ path: "/work/repo/rules/default.yaml", text: "team: x\n" }]);
  });

  it("writes nothing when the dialog is cancelled", async () => {
    expect(await saveTextFileWithDialog("default.yaml", "x")).toBe(false);
    expect(dialog.written).toEqual([]);
  });

  it("reduces the suggested name to its last path segment", async () => {
    dialog.folder = { path: "/work/repo" };
    await saveTextFileWithDialog("../../etc/passwd", "x");
    await saveTextFileWithDialog("..\\\\evil.yaml", "x");
    expect(dialog.options?.defaultUri?.path).toBe("/work/repo/evil.yaml");
  });
});
