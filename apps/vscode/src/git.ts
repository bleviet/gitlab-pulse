import * as vscode from "vscode";

import { ApiError } from "./shared";

/** The part of the built-in `vscode.git` extension API used here. */
interface GitRepository {
  createBranch(name: string, checkout: boolean, ref?: string): Promise<void>;
}

interface GitApi {
  repositories: GitRepository[];
}

interface GitExtension {
  getAPI(version: 1): GitApi;
}

/** Creates `name` from HEAD in the first repository and checks it out. */
export async function createBranchInFirstRepository(name: string): Promise<void> {
  const extension = vscode.extensions.getExtension<GitExtension>("vscode.git");
  if (!extension) throw new ApiError("The built-in Git extension is not available.", 422);
  const exports: GitExtension | undefined = extension.isActive
    ? extension.exports
    : await extension.activate();
  if (!exports) throw new ApiError("The built-in Git extension is disabled.", 422);
  const repository = exports.getAPI(1).repositories[0];
  if (!repository) {
    throw new ApiError("Open a folder that contains a Git repository to create a branch.", 422);
  }
  try {
    await repository.createBranch(name, true);
  } catch (error) {
    throw new ApiError(
      `Could not create branch ${name}: ${error instanceof Error ? error.message : String(error)}`,
      409,
    );
  }
}
