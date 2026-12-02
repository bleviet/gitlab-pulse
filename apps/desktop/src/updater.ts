/**
 * In-app updates. The Rust side registers the updater plugin only in builds
 * compiled with the `updater` cargo feature (which CI enables when the signing
 * key is configured), and `app_info.updater` says whether this build has it.
 * Everything here is skipped otherwise.
 */

import type { AppInfo } from "./boot";

export interface UpdateHandle {
  version: string;
  downloadAndInstall(): Promise<void>;
}

export interface UpdaterDeps {
  info: AppInfo;
  /** `check()` of `@tauri-apps/plugin-updater`; null when no update is available. */
  check: () => Promise<UpdateHandle | null>;
  /** Shows a yes/no question; true when the user agrees. */
  ask: (message: string) => Promise<boolean>;
  relaunch: () => Promise<void>;
  log: (message: string) => void;
}

/** Checks once; installs and restarts only when the user agrees. Never throws. */
export async function checkForUpdates({ info, check, ask, relaunch, log }: UpdaterDeps): Promise<void> {
  if (!info.updater) return;
  try {
    const update = await check();
    if (update === null) return;
    const agreed = await ask(
      `Insights for GitLab ${update.version} is available (you have ${info.version}). Install it and restart now?`,
    );
    if (!agreed) return;
    await update.downloadAndInstall();
    await relaunch();
  } catch (error) {
    log(`Update check failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
