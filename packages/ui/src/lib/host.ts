import type { GitLabAccount } from "./types";

/**
 * A saved connection. Tokens never appear here: the host keeps them in its
 * own secret store (OS keychain, VS Code SecretStorage).
 */
export interface Profile {
  id: string;
  name: string;
  kind: "local" | "remote";
  gitlabUrl?: string;
  projectIds?: number[];
  syncIntervalMinutes?: number;
  serverUrl?: string;
  /** Set by `listProfiles` for a Local profile with a saved write token; never saved with a profile. */
  hasWriteToken?: boolean;
}

export interface DiscoveredProject {
  id: number;
  path_with_namespace: string;
  name: string;
}

export interface HostCapabilities {
  createBranch?: (projectId: number, iid: number, title: string) => Promise<string>;
  /**
   * Saves a text file through the host's save dialog, since a webview cannot
   * download files. Resolves false when the user cancels.
   */
  saveTextFile?: (fileName: string, text: string) => Promise<boolean>;
  /** Opens an http(s) link in the system browser; a script-generated link click is not reliably accepted by the hosts. */
  openExternal?: (url: string) => Promise<void>;
}

/** What a desktop or VS Code shell offers beyond a data transport. */
export interface InsightsHost {
  kind: "vscode" | "desktop";
  listProfiles(): Promise<Profile[]>;
  /**
   * `token` (read) and `writeToken` are only sent for Local profiles that need a new or changed
   * PAT; the host stores them. `writeToken`: a string stores, `null` deletes, absent keeps.
   */
  saveProfile(profile: Profile, token?: string, writeToken?: string | null): Promise<void>;
  deleteProfile(id: string): Promise<void>;
  activeProfileId(): Promise<string | null>;
  switchProfile(id: string): Promise<void>;
  validateGitLab(baseUrl: string, token: string): Promise<GitLabAccount>;
  discoverProjects(baseUrl: string, token: string, search: string): Promise<DiscoveredProject[]>;
  capabilities: HostCapabilities;
}

let activeHost: InsightsHost | null = null;

export function setHost(host: InsightsHost | null): void {
  activeHost = host;
}

export function getHost(): InsightsHost | null {
  return activeHost;
}

/** Instance label shown in the top bar: "Local · Work" or "Remote · insights.example.com". */
export function profileBadge(profile: Profile): string {
  if (profile.kind === "local") return `Local · ${profile.name}`;
  let host = profile.serverUrl ?? profile.name;
  try {
    host = new URL(host).host;
  } catch {
    // keep the raw value when it is not an absolute URL
  }
  return `Remote · ${host}`;
}
