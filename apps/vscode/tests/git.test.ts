import { afterEach, describe, expect, it, vi } from "vitest";

import { createBranchInFirstRepository } from "../src/git";
import { setGitExtension as setGit } from "./vscodeMock";

afterEach(() => setGit(undefined));

function git(repositories: { createBranch: ReturnType<typeof vi.fn> }[]) {
  return {
    isActive: false,
    exports: { getAPI: () => ({ repositories }) },
    activate: async () => ({ getAPI: () => ({ repositories }) }),
  };
}

describe("create branch", () => {
  it("creates and checks out the branch in the first repository", async () => {
    const first = { createBranch: vi.fn().mockResolvedValue(undefined) };
    const second = { createBranch: vi.fn() };
    setGit(git([first, second]));

    await createBranchInFirstRepository("126-showcase");

    expect(first.createBranch).toHaveBeenCalledWith("126-showcase", true);
    expect(second.createBranch).not.toHaveBeenCalled();
  });

  it("fails clearly without a repository or Git extension", async () => {
    setGit(git([]));
    await expect(createBranchInFirstRepository("x")).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining("Git repository"),
    });
    setGit(undefined);
    await expect(createBranchInFirstRepository("x")).rejects.toMatchObject({ status: 422 });
    setGit({ isActive: false, exports: undefined, activate: async () => undefined });
    await expect(createBranchInFirstRepository("x")).rejects.toMatchObject({
      status: 422,
      message: "The built-in Git extension is disabled.",
    });
    setGit({ isActive: true, exports: undefined, activate: async () => undefined });
    await expect(createBranchInFirstRepository("x")).rejects.toMatchObject({ status: 422 });
  });

  it("reports a git failure such as an existing branch", async () => {
    setGit(git([{ createBranch: vi.fn().mockRejectedValue(new Error("already exists")) }]));
    await expect(createBranchInFirstRepository("x")).rejects.toMatchObject({
      message: "Could not create branch x: already exists",
    });
  });
});
