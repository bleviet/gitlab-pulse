/** The `host.*` bridge methods: profile management, GitLab onboarding calls, branch creation, file export, opening links. */

import { HostError, checks } from "@insights-for-gitlab/core";

import { branchName } from "./branch";
import { discoverProjects, validateGitLab } from "./gitlabHost";
import type { GitLabFetch } from "./gitlabHost";
import type { ProfileStore } from "./profiles";
import type { SessionManager } from "./sessionManager";
import type { Profile, InsightsHostHandlers } from "./shared";

export interface HostHandlerDeps {
  store: ProfileStore;
  manager: SessionManager;
  fetch: GitLabFetch;
  /** Creates and checks out the branch in the first Git repository; rejects when there is none. */
  createBranch: (name: string) => Promise<void>;
  /** Asks the user where to save `text` and writes it; false when the user cancels. */
  saveTextFile: (fileName: string, text: string) => Promise<boolean>;
  /** Opens `url` in the system browser. */
  openExternal: (url: string) => Promise<void>;
}

function profileArg(value: unknown): Profile {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HostError(422, "The profile must be an object.");
  }
  return value as Profile;
}

function idArg(value: unknown): string {
  return checks.text(value, "The profile id");
}

export function createHostHandlers({
  store,
  manager,
  fetch,
  createBranch,
  saveTextFile,
  openExternal,
}: HostHandlerDeps): InsightsHostHandlers {
  return {
    listProfiles: async () =>
      Promise.all(
        store.list().map(async (profile) =>
          profile.kind === "local" && (await store.writeToken(profile.id)) !== null
            ? { ...profile, hasWriteToken: true }
            : profile,
        ),
      ),

    saveProfile: async (profile, token, writeToken) => {
      const given = profileArg(profile);
      const secret = checks.optionalToken(token);
      const writeSecret = writeToken === undefined ? undefined : checks.optionalToken(writeToken, "The write token");
      if (store.changesInstance(given)) await manager.release(given.id);
      const saved = await store.save(given, secret, writeSecret);
      if (store.activeId() === saved.id) await manager.reload();
    },

    deleteProfile: async (id) => {
      const profileId = idArg(id);
      await manager.release(profileId);
      await store.delete(profileId);
    },

    activeProfileId: async () => store.activeId(),

    switchProfile: async (id) => manager.switchTo(idArg(id)),

    validateGitLab: async (baseUrl, token) =>
      validateGitLab(fetch, checks.httpUrl(baseUrl, "The GitLab URL"), checks.text(token, "The token")),

    discoverProjects: async (baseUrl, token, search) =>
      discoverProjects(
        fetch,
        checks.httpUrl(baseUrl, "The GitLab URL"),
        checks.text(token, "The token"),
        checks.text(search, "The search text"),
      ),

    createBranch: async (projectId, iid, title) => {
      checks.positiveId(projectId, "The project id");
      const name = branchName(checks.positiveId(iid, "The issue iid"), checks.text(title, "The title"));
      await createBranch(name);
      return name;
    },

    saveTextFile: async (fileName, text) =>
      saveTextFile(checks.text(fileName, "The file name"), checks.text(text, "The file text")),

    openExternal: async (url) => openExternal(checks.externalUrl(url, "The link")),
  };
}
