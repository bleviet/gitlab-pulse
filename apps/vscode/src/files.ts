import { homedir } from "node:os";
import { posix } from "node:path";

import * as vscode from "vscode";

/**
 * Saves `text` where the user chooses: a webview cannot download files, so the
 * dashboard's rule export goes through the host. The file name is reduced to
 * its last path segment. Returns false when the user cancels the dialog.
 */
export async function saveTextFileWithDialog(fileName: string, text: string): Promise<boolean> {
  const name = posix.basename(fileName.replace(/\\/g, "/")) || "export.txt";
  const extension = posix.extname(name).slice(1);
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
  const target = await vscode.window.showSaveDialog({
    defaultUri: folder ? vscode.Uri.joinPath(folder, name) : vscode.Uri.file(posix.join(homedir().replace(/\\/g, "/"), name)),
    ...(extension ? { filters: { [extension.toUpperCase()]: [extension], "All files": ["*"] } } : {}),
    saveLabel: "Save",
  });
  if (target === undefined) return false;
  await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(text));
  return true;
}
