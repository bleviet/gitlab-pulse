import { getHost } from "./host";

const RULE_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

export function isValidRuleName(name: string): boolean {
  return RULE_NAME_PATTERN.test(name);
}

/** Derive a rule set name from an uploaded file name ("Platform Team.yml" -> "platform-team"). */
export function ruleNameFromFile(fileName: string): string {
  return fileName
    .replace(/\.ya?ml$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "");
}

/** Saves through the host's file dialog when it has one (webviews cannot download), else as a browser download. */
export async function downloadTextFile(fileName: string, text: string, mimeType = "text/yaml"): Promise<void> {
  const saveTextFile = getHost()?.capabilities.saveTextFile;
  if (saveTextFile) {
    await saveTextFile(fileName, text);
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
