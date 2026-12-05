import type { MouseEvent } from "react";

import { getHost } from "./host";

/** `url` when it is an http(s) URL, else null: GitLab data never becomes a `javascript:` or `data:` link. */
export function httpUrl(url: string | null): string | null {
  return url !== null && /^https?:\/\//i.test(url) ? url : null;
}

export function isPlainLeftClick(e: MouseEvent): boolean {
  return e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
}

/**
 * Opens `url` in the system browser: through the host (VS Code, the desktop app), whose link
 * handling does not accept a script-generated click, or in a new tab in the browser.
 */
export async function openExternal(url: string): Promise<void> {
  const open = getHost()?.capabilities.openExternal;
  if (open) await open(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}
