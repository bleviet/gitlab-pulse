import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IssueHostActions } from "../../components/IssueHostActions";
import { OnboardingModal } from "../../components/OnboardingModal";
import { ProfileSwitcher } from "../../components/ProfileSwitcher";
import { TopBar } from "../../components/TopBar";
import { EditModeBar } from "../../components/settings/EditModeBar";
import { ImportRuleDialog } from "../../components/settings/ImportRuleDialog";
import { useRuleSetActions } from "../../components/settings/useRuleSetActions";
import { getHost, profileBadge, setHost, type Profile, type InsightsHost } from "../host";
import { ApiError } from "../transport";
import { downloadTextFile, ruleNameFromFile } from "../ruleFile";
import type { GitLabAccount, RuleSetItem } from "../types";

const importRuleText = vi.fn();
const previewRuleImport = vi.fn();
vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  importRuleText: (...args: unknown[]) => importRuleText(...args),
  previewRuleImport: (...args: unknown[]) => previewRuleImport(...args),
}));

function fakeHost(initial: Profile[] = [], activeId: string | null = null) {
  let profiles = [...initial];
  let active = activeId;
  const host = {
    kind: "vscode",
    listProfiles: vi.fn(async () => [...profiles]),
    saveProfile: vi.fn(async (profile: Profile, ..._tokens: (string | null | undefined)[]) => {
      profiles = [...profiles.filter((p) => p.id !== profile.id), profile];
    }),
    deleteProfile: vi.fn(async (id: string) => {
      profiles = profiles.filter((p) => p.id !== id);
      if (active === id) active = null;
    }),
    activeProfileId: vi.fn(async () => active),
    switchProfile: vi.fn(async (id: string) => {
      active = id;
    }),
    validateGitLab: vi.fn(
      async (_baseUrl: string, _token: string): Promise<GitLabAccount> => ({
        name: "Ada Lovelace",
        username: "ada",
        avatar_url: null,
        web_url: null,
        scopes: ["read_api"],
      }),
    ),
    discoverProjects: vi.fn(async () => [
      { id: 11, path_with_namespace: "grp/alpha", name: "alpha" },
      { id: 12, path_with_namespace: "grp/beta", name: "beta" },
    ]),
    capabilities: {},
  } satisfies InsightsHost;
  return host;
}

const work: Profile = { id: "w", name: "Work", kind: "local", gitlabUrl: "https://gl.example", projectIds: [1] };
const lab: Profile = { id: "r", name: "Lab", kind: "remote", serverUrl: "https://insights.example.com:8501" };

afterEach(() => {
  setHost(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("host registry", () => {
  it("has no host by default and formats the instance badge", () => {
    expect(getHost()).toBeNull();
    expect(profileBadge(work)).toBe("Local · Work");
    expect(profileBadge(lab)).toBe("Remote · insights.example.com:8501");
  });
});

describe("ProfileSwitcher", () => {
  it("shows the active instance and switches profiles", async () => {
    const host = fakeHost([work, lab], "w");
    const onSwitched = vi.fn();
    render(<ProfileSwitcher host={host} onSwitched={onSwitched} />);

    const badge = await screen.findByRole("button", { name: "Instance: Local · Work" });
    fireEvent.click(badge);
    fireEvent.click(screen.getByRole("button", { name: "Remote · insights.example.com:8501" }));

    await waitFor(() => expect(host.switchProfile).toHaveBeenCalledWith("r"));
    await waitFor(() => expect(onSwitched).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByRole("button", { name: "Instance: Remote · insights.example.com:8501" }),
    ).toBeInTheDocument();
  });

  it("keeps the full instance name in the tooltip", async () => {
    render(<ProfileSwitcher host={fakeHost([lab], "r")} onSwitched={vi.fn()} />);
    const badge = await screen.findByRole("button", { name: /Instance:/ });
    expect(badge).toHaveAttribute("title", "Remote · insights.example.com:8501 (switch instance)");
  });

  it("deletes a profile after confirmation", async () => {
    const host = fakeHost([work, lab], "w");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ProfileSwitcher host={host} onSwitched={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: /Instance:/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Lab" }));

    await waitFor(() => expect(host.deleteProfile).toHaveBeenCalledWith("r"));
  });

  it("edits a profile without switching when it is not the active one", async () => {
    const host = fakeHost([work, lab], "w");
    render(<ProfileSwitcher host={host} onSwitched={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: /Instance:/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Lab" }));
    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Lab 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(host.saveProfile).toHaveBeenCalledWith(
        { ...lab, name: "Lab 2" },
        undefined,
      ),
    );
    expect(host.switchProfile).not.toHaveBeenCalled();
  });

  it("renders the Add-profile dialog on document.body, outside the top bar", async () => {
    const host = fakeHost([work], "w");
    const { container } = render(
      <header className="insights-topbar">
        <ProfileSwitcher host={host} onSwitched={vi.fn()} />
      </header>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Instance:/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));

    const dialog = await screen.findByRole("dialog", { name: "Add profile" });
    const backdrop = dialog.parentElement as HTMLElement;
    expect(backdrop.parentElement).toBe(document.body);
    expect(container.querySelector(".insights-topbar")).not.toContainElement(dialog);
  });

  it("opens onboarding when the host has no profiles", async () => {
    const host = fakeHost([]);
    render(<ProfileSwitcher host={host} onSwitched={vi.fn()} />);
    expect(await screen.findByRole("dialog", { name: "Connect Insights for GitLab" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });
});

describe("OnboardingModal", () => {
  it("creates a local profile: validate token, pick projects, save and switch", async () => {
    const host = fakeHost();
    const onSaved = vi.fn();
    render(<OnboardingModal host={host} required activate onSaved={onSaved} />);

    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("GitLab URL"), {
      target: { value: "https://gl.example" },
    });
    fireEvent.change(screen.getByLabelText("Read token"), {
      target: { value: "glpat-secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validate" }));
    expect(await screen.findByText(/Signed in as Ada Lovelace/)).toBeInTheDocument();
    expect(host.validateGitLab).toHaveBeenCalledWith("https://gl.example", "glpat-secret");

    fireEvent.change(screen.getByLabelText("Projects"), { target: { value: "alp" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "grp/alpha" }));
    expect(host.discoverProjects).toHaveBeenCalledWith("https://gl.example", "glpat-secret", "alp");
    expect(screen.getByLabelText("Sync every (minutes)")).toHaveValue(5);

    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Work" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const [profile, token] = host.saveProfile.mock.calls[0] as unknown as [Profile, string];
    expect(profile).toMatchObject({
      name: "Work",
      kind: "local",
      gitlabUrl: "https://gl.example",
      projectIds: [11],
      syncIntervalMinutes: 5,
    });
    expect(profile).not.toHaveProperty("token");
    expect(token).toBe("glpat-secret");
    expect(host.switchProfile).toHaveBeenCalledWith(profile.id);
  });

  it("warns before a changed GitLab URL clears the stored data", async () => {
    const host = fakeHost();
    const onSaved = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<OnboardingModal host={host} initial={work} activate={false} onSaved={onSaved} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("GitLab URL"), {
      target: { value: "https://other-gitlab.example" },
    });
    expect(screen.getByText(/removes this profile's stored issues and rules/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Read token"), { target: { value: "glpat-new" } });
    fireEvent.click(screen.getByRole("button", { name: "Validate" }));
    await screen.findByText(/Signed in as/);

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(host.saveProfile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[0]?.[0]).toMatch(/removes this profile's stored issues and rules/);
  });

  it("does not warn when the URL only differs by a trailing slash", () => {
    render(<OnboardingModal host={fakeHost()} initial={work} activate={false} onSaved={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("GitLab URL"), {
      target: { value: `${work.gitlabUrl}/` },
    });
    expect(screen.queryByText(/removes this profile's stored issues/)).not.toBeInTheDocument();
  });

  it("shows a validation failure and keeps Save disabled", async () => {
    const host = fakeHost();
    host.validateGitLab.mockRejectedValueOnce(new Error("401 Unauthorized"));
    render(<OnboardingModal host={host} required activate onSaved={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Read token"), { target: { value: "bad" } });
    fireEvent.click(screen.getByRole("button", { name: "Validate" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("401 Unauthorized");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("requires validation whenever a new token is entered, also when editing", async () => {
    const host = fakeHost([work], "w");
    render(<OnboardingModal host={host} initial={work} activate={false} onSaved={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Read token"), { target: { value: "glpat-new" } });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Validate" }));
    await screen.findByText(/Signed in as/);
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  describe("read and write tokens", () => {
    const account = (scopes: string[] | null) => ({
      name: "Ada Lovelace",
      username: "ada",
      avatar_url: null,
      web_url: null,
      scopes,
    });
    const readWarning = /This token can change GitLab\. For a read-only setup, use a read_api token here and enter this one as write token\./;

    it("shows the scopes of the read token and warns, without blocking, when it has the api scope", async () => {
      const host = fakeHost([work], "w");
      host.validateGitLab.mockResolvedValueOnce(account(["read_api"]));
      render(<OnboardingModal host={host} initial={work} activate={false} onSaved={vi.fn()} onClose={vi.fn()} />);
      expect(screen.getByText("read_api scope: sync and reading")).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText("Read token"), { target: { value: "r" } });
      fireEvent.click(screen.getByRole("button", { name: "Validate" }));
      expect(await screen.findByText("Scopes: read_api")).toBeInTheDocument();
      expect(screen.queryByText(readWarning)).not.toBeInTheDocument();

      host.validateGitLab.mockResolvedValueOnce(account(["api", "read_user"]));
      fireEvent.change(screen.getByLabelText("Read token"), { target: { value: "r2" } });
      fireEvent.click(screen.getByRole("button", { name: "Validate" }));
      expect(await screen.findByText(readWarning)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    });

    it("notes when GitLab did not report the scopes", async () => {
      const host = fakeHost([work], "w");
      host.validateGitLab.mockResolvedValueOnce(account(null));
      render(<OnboardingModal host={host} initial={work} activate={false} onSaved={vi.fn()} onClose={vi.fn()} />);
      fireEvent.change(screen.getByLabelText("Read token"), { target: { value: "r" } });
      fireEvent.click(screen.getByRole("button", { name: "Validate" }));
      expect(await screen.findByText("GitLab did not report this token's scopes.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    });

    it("blocks saving a write token without the api scope, and saves one that has it", async () => {
      const host = fakeHost([work], "w");
      render(<OnboardingModal host={host} initial={work} activate={false} onSaved={vi.fn()} onClose={vi.fn()} />);
      expect(screen.getByText(/api scope: creating and editing issues\. Without it, the read token is used for changes too\./)).toBeInTheDocument();

      host.validateGitLab.mockResolvedValueOnce(account(["read_api"]));
      fireEvent.change(screen.getByLabelText("Write token (optional)"), { target: { value: "w" } });
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Validate write token" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("The write token needs the api scope.");
      expect(host.validateGitLab).toHaveBeenLastCalledWith("https://gl.example", "w");
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

      host.validateGitLab.mockResolvedValueOnce(account(["api"]));
      fireEvent.change(screen.getByLabelText("Write token (optional)"), { target: { value: "w2" } });
      fireEvent.click(screen.getByRole("button", { name: "Validate write token" }));
      await screen.findByText("Scopes: api");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(host.saveProfile).toHaveBeenCalledTimes(1));
      expect(host.saveProfile).toHaveBeenCalledWith(expect.objectContaining({ id: "w" }), undefined, "w2");
    });

    it("ignores a validation that finishes after the token or URL changed", async () => {
      const host = fakeHost([work], "w");
      let finish: (value: GitLabAccount) => void = () => {};
      host.validateGitLab.mockImplementationOnce(
        () => new Promise<GitLabAccount>((resolve) => (finish = resolve)),
      );
      render(<OnboardingModal host={host} initial={work} activate={false} onSaved={vi.fn()} onClose={vi.fn()} />);

      fireEvent.change(screen.getByLabelText("Write token (optional)"), { target: { value: "a" } });
      fireEvent.click(screen.getByRole("button", { name: "Validate write token" }));
      fireEvent.change(screen.getByLabelText("Write token (optional)"), { target: { value: "b" } });
      await act(async () => finish(account(["api"])));
      expect(screen.queryByText("Scopes: api")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

      host.validateGitLab.mockImplementationOnce(
        () => new Promise<GitLabAccount>((resolve) => (finish = resolve)),
      );
      fireEvent.change(screen.getByLabelText("Read token"), { target: { value: "r" } });
      fireEvent.click(screen.getByRole("button", { name: "Validate" }));
      fireEvent.change(screen.getByLabelText("GitLab URL"), { target: { value: "https://other.example" } });
      await act(async () => finish(account(["read_api"])));
      expect(screen.queryByText(/Signed in as/)).not.toBeInTheDocument();
    });

    it("accepts a write token whose scopes are unknown", async () => {
      const host = fakeHost([work], "w");
      host.validateGitLab.mockResolvedValueOnce(account(null));
      render(<OnboardingModal host={host} initial={work} activate={false} onSaved={vi.fn()} onClose={vi.fn()} />);
      fireEvent.change(screen.getByLabelText("Write token (optional)"), { target: { value: "w" } });
      fireEvent.click(screen.getByRole("button", { name: "Validate write token" }));
      await screen.findByText("GitLab did not report this token's scopes.");
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    });

    it("shows a saved write token with Replace and Remove, and removes it with null", async () => {
      const saved = { ...work, hasWriteToken: true };
      const host = fakeHost([saved], "w");
      render(<OnboardingModal host={host} initial={saved} activate={false} onSaved={vi.fn()} onClose={vi.fn()} />);

      expect(screen.getByText("A write token is saved.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Replace" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      expect(screen.getByText("The saved write token is removed when you save.")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(host.saveProfile).toHaveBeenCalledTimes(1));
      const [profile, readToken, writeToken] = host.saveProfile.mock.calls[0] as unknown as [Profile, unknown, unknown];
      expect(profile).not.toHaveProperty("hasWriteToken");
      expect(readToken).toBeUndefined();
      expect(writeToken).toBeNull();
    });

    it("keeps a saved write token untouched, and offers an input after Replace", async () => {
      const saved = { ...work, hasWriteToken: true };
      const host = fakeHost([saved], "w");
      render(<OnboardingModal host={host} initial={saved} activate={false} onSaved={vi.fn()} onClose={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(host.saveProfile).toHaveBeenCalledTimes(1));
      expect(host.saveProfile.mock.calls[0]).toHaveLength(2);
    });

    it("offers the write token field for Local profiles only", () => {
      render(<OnboardingModal host={fakeHost()} required activate onSaved={vi.fn()} />);
      expect(screen.getByLabelText("Write token (optional)")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Connect to an Insights server" }));
      expect(screen.queryByLabelText("Write token (optional)")).not.toBeInTheDocument();
    });
  });

  it("creates a remote profile from a server URL", async () => {
    const host = fakeHost();
    const onSaved = vi.fn();
    render(<OnboardingModal host={host} required activate onSaved={onSaved} />);

    fireEvent.click(screen.getByRole("button", { name: "Connect to an Insights server" }));
    fireEvent.change(screen.getByLabelText("Server URL"), {
      target: { value: "https://insights.example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const [profile, token] = host.saveProfile.mock.calls[0] as unknown as [Profile, unknown];
    expect(profile).toMatchObject({
      kind: "remote",
      name: "insights.example.com",
      serverUrl: "https://insights.example.com",
    });
    expect(token).toBeUndefined();
    expect(host.switchProfile).toHaveBeenCalledWith(profile.id);
  });
});

describe("TopBar host integration", () => {
  const baseProps = {
    chartsVisible: false,
    theme: "dark" as const,
    colorTheme: "bahonavi" as const,
    valueMode: "count" as const,
    isAdmin: false,
    editMode: false,
    unlockPopoverOpen: false,
    refreshing: false,
    onRefreshData: vi.fn(),
    onToggleCharts: vi.fn(),
    onChangeValueMode: vi.fn(),
    onChangeTheme: vi.fn(),
    onChangeColorTheme: vi.fn(),
    onOpenAdmin: vi.fn(),
    onNewIssue: vi.fn(),
    issues: [],
    onShowIssue: vi.fn(),
    onToggleEditMode: vi.fn(),
    onCloseUnlockPopover: vi.fn(),
    onLogin: vi.fn(),
    onUnlocked: vi.fn(),
  };

  it("renders no instance badge without a host", () => {
    const { container } = render(<TopBar {...baseProps} />);
    expect(container.querySelector(".profile-badge")).toBeNull();
    expect(screen.queryByText(/Local ·|Remote ·|No profile/)).toBeNull();
  });

  it("renders the instance badge with a host", async () => {
    render(<TopBar {...baseProps} host={fakeHost([work], "w")} />);
    expect(await screen.findByText("Local · Work")).toBeInTheDocument();
  });
});

describe("IssueHostActions", () => {
  const issue = { project_id: 3, iid: 7, title: "Login fails" };

  it("copies the iid and creates a branch when the host supports it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "navigator",
      Object.create(navigator, { clipboard: { value: { writeText } } }),
    );
    const createBranch = vi.fn().mockResolvedValue("7-login-fails");
    const host = { ...fakeHost(), capabilities: { createBranch } };
    render(<IssueHostActions host={host} issue={issue} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy #7" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("#7"));

    fireEvent.click(screen.getByRole("button", { name: "Create branch" }));
    expect(await screen.findByText("7-login-fails")).toBeInTheDocument();
    expect(createBranch).toHaveBeenCalledWith(3, 7, "Login fails");
  });

  it("offers no branch button without the capability", () => {
    render(<IssueHostActions host={fakeHost()} issue={issue} />);
    expect(screen.getByRole("button", { name: "Copy #7" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create branch" })).toBeNull();
  });
});

describe("rule export and import", () => {
  const ruleSet = { name: "default", revision: "r", rule: { team: "Core", project_ids: [] } } as unknown as RuleSetItem;

  beforeEach(() => {
    importRuleText.mockReset();
    previewRuleImport.mockReset();
    previewRuleImport.mockResolvedValue({ problems: [], impact: null });
  });

  it("derives rule names from file names", () => {
    expect(ruleNameFromFile("Platform Team.yml")).toBe("platform-team");
    expect(ruleNameFromFile("default.yaml")).toBe("default");
  });

  it("downloads the YAML as <name>.yaml", () => {
    const createObjectURL = vi.fn(() => "blob:x");
    const revokeObjectURL = vi.fn();
    const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const downloads: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push(this.download);
    });

    try {
      downloadTextFile("default.yaml", "team: x\n");
    } finally {
      Object.assign(URL, { createObjectURL: saved.create, revokeObjectURL: saved.revoke });
    }

    expect(click).toHaveBeenCalledTimes(1);
    expect(downloads).toEqual(["default.yaml"]);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:x");
  });

  it("saves through the host dialog instead of a browser download when the host offers it", async () => {
    const saveTextFile = vi.fn().mockResolvedValue(true);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    setHost({ ...fakeHost(), capabilities: { saveTextFile } });

    try {
      await downloadTextFile("default.yaml", "team: x\n");
    } finally {
      setHost(null);
    }

    expect(saveTextFile).toHaveBeenCalledWith("default.yaml", "team: x\n");
    expect(click).not.toHaveBeenCalled();
  });

  it("exposes Export YAML and Import YAML in the More menu", () => {
    const onExportYaml = vi.fn();
    const onImportYaml = vi.fn();
    render(
      <EditModeBar
        loadState="ready"
        loadError={null}
        chartsVisible
        ruleSets={[ruleSet]}
        selected={ruleSet}
        defaultName="default"
        dirty={false}
        saving={false}
        problemCount={0}
        problemCountBySection={{}}
        unplacedProblems={[]}
        loadErrors={[]}
        notice={null}
        activePopover={null}
        onRetryLoad={vi.fn()}
        onSelectRuleSet={vi.fn()}
        onOpenPopover={vi.fn()}
        onOpenBrokenFile={vi.fn()}
        onNewRuleSet={vi.fn()}
        onExportYaml={onExportYaml}
        onImportYaml={onImportYaml}
        onDiscard={vi.fn()}
        onSave={vi.fn()}
        onDismissNotice={vi.fn()}
        onReloadLatest={vi.fn()}
        onLock={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /More/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Export YAML" }));
    expect(onExportYaml).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /More/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Import YAML" }));
    expect(onImportYaml).toHaveBeenCalledTimes(1);
  });

  const dialogProps = {
    existingNames: ["default"],
    busy: false,
    problems: [],
    error: null,
    onImport: vi.fn(),
    onSessionExpired: vi.fn(),
    onClose: vi.fn(),
  };

  function pickFile(name: string, content: string) {
    const file = new File([content], name, { type: "text/yaml" });
    Object.defineProperty(file, "text", { value: async () => content });
    fireEvent.change(screen.getByLabelText("YAML file"), { target: { files: [file] } });
  }

  it("reads a file, proposes a name, previews the impact and submits", async () => {
    const onImport = vi.fn();
    previewRuleImport.mockResolvedValue({
      problems: [],
      impact: {
        total_issues: 12,
        project_ids: [1, 2],
        types: [{ name: "Bug", before: 3, after: 5 }],
        impacts: [],
        priorities: [],
        stages: [],
        contexts: [],
        quality: [],
      },
    });
    render(<ImportRuleDialog {...dialogProps} onImport={onImport} />);
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();

    pickFile("Default.yaml", "team: x\n");

    await waitFor(() => expect(screen.getByLabelText("Rule set name")).toHaveValue("default"));
    expect(screen.getByText(/This replaces the rule set "default"/)).toBeInTheDocument();
    expect(await screen.findByText(/Affects 12 issues in 2 projects/)).toBeInTheDocument();
    expect(screen.getByText(/Bug: 3 → 5/)).toBeInTheDocument();
    expect(previewRuleImport).toHaveBeenCalledWith("default", "team: x\n", expect.any(AbortSignal));

    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(onImport).toHaveBeenCalledWith("default", "team: x\n");
  });

  it("blocks the import while the preview reports validation problems", async () => {
    previewRuleImport.mockRejectedValue(
      new ApiError("1 problem needs fixing before these rules can be saved.", 422, [
        { path: "team", message: "Team is required" },
      ]),
    );
    render(<ImportRuleDialog {...dialogProps} existingNames={[]} />);
    pickFile("bad.yaml", "team: ''\n");

    expect(await screen.findByText(/Team is required/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("1 problem needs fixing");
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
  });

  it("reports an expired session from the preview", async () => {
    const onSessionExpired = vi.fn();
    previewRuleImport.mockRejectedValue(new ApiError("Admin login required", 401));
    render(<ImportRuleDialog {...dialogProps} onSessionExpired={onSessionExpired} />);
    pickFile("x.yaml", "team: x\n");

    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1));
  });

  it("lists validation problems from a failed import", () => {
    render(
      <ImportRuleDialog
        {...dialogProps}
        existingNames={[]}
        problems={[{ path: "team", message: "Team is required" }]}
        error="1 problem needs fixing before these rules can be saved."
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("1 problem needs fixing");
    expect(screen.getByText(/Team is required/)).toBeInTheDocument();
  });

  it("imports through the API, reloads the list and keeps problems on failure", async () => {
    const load = vi.fn().mockResolvedValue(undefined);
    const onReloadDashboard = vi.fn().mockResolvedValue(undefined);
    const setNotice = vi.fn();
    const onSessionExpired = vi.fn();
    const { result } = renderHook(() =>
      useRuleSetActions({ selected: null, load, onReloadDashboard, setNotice, onSessionExpired }),
    );

    importRuleText.mockResolvedValueOnce({
      rule_set: { name: "platform" },
      job: { success: true },
    });
    let ok = false;
    await act(async () => {
      ok = await result.current.importText("platform", "team: platform\n");
    });
    expect(ok).toBe(true);
    expect(importRuleText).toHaveBeenCalledWith("platform", "team: platform\n");
    expect(load).toHaveBeenCalledWith("platform");
    expect(onReloadDashboard).toHaveBeenCalled();
    expect(setNotice).toHaveBeenCalledWith(expect.objectContaining({ kind: "success" }));

    const problems = [{ path: "team", message: "Required" }];
    importRuleText.mockRejectedValueOnce(new ApiError("1 problem needs fixing", 422, problems));
    await act(async () => {
      ok = await result.current.importText("platform", "team: ''\n");
    });
    expect(ok).toBe(false);
    expect(result.current.importError).toBe("1 problem needs fixing");
    expect(result.current.importProblems).toEqual(problems);

    importRuleText.mockRejectedValueOnce(new ApiError("Admin login required", 401));
    await act(async () => {
      await result.current.importText("platform", "x");
    });
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
  });
});
