import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BridgeRpc,
  VsCodeBridgeTransport,
  createBridgeHost,
  handleRpcRequest,
  type InsightsHostEvent,
  type InsightsRpcRequest,
} from "../bridge";
import { setGitLabToken, clearGitLabToken } from "../gitlabToken";
import { ApiError } from "../transport";

type Handler = (message: unknown) => void;

/** In-memory loopback: webview posts go to `serve`, replies come back via onMessage. */
function loopback(serve: (request: InsightsRpcRequest) => Promise<unknown>) {
  const handlers = new Set<Handler>();
  const requests: InsightsRpcRequest[] = [];
  const deliver = (message: unknown) => handlers.forEach((h) => h(message));
  const post = (message: InsightsRpcRequest) => {
    requests.push(message);
    void serve(message).then(deliver);
  };
  const onMessage = (handler: Handler) => {
    handlers.add(handler);
    return () => handlers.delete(handler);
  };
  return { post, onMessage, deliver, requests };
}

describe("VsCodeBridgeTransport", () => {
  it("round-trips typed requests through the host handlers", async () => {
    const fetchRules = vi.fn().mockResolvedValue({ rule_sets: [], default_name: null });
    const saveRuleText = vi.fn().mockResolvedValue({ ok: true });
    const bus = loopback((req) => handleRpcRequest({ fetchRules, saveRuleText }, req));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    await expect(transport.fetchRules()).resolves.toEqual({ rule_sets: [], default_name: null });
    await transport.saveRuleText("default", "rev1", "team: x\n");

    expect(bus.requests[0]).toMatchObject({ kind: "insights-rpc", method: "fetchRules", params: [] });
    expect(bus.requests[1].method).toBe("saveRuleText");
    expect(bus.requests[1].params).toEqual(["default", "rev1", "team: x\n"]);
    expect(saveRuleText).toHaveBeenCalledWith("default", "rev1", "team: x\n");
  });

  it("sends the description search calls without a token", async () => {
    const searchIssueTextIds = vi.fn().mockResolvedValue({ hits: [{ id: 4 }] });
    const fetchIssueTextSnippets = vi.fn().mockResolvedValue({ snippets: [] });
    const bus = loopback((req) => handleRpcRequest({ searchIssueTextIds, fetchIssueTextSnippets }, req));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    await expect(transport.searchIssueTextIds("gateway")).resolves.toEqual({ hits: [{ id: 4 }] });
    await transport.fetchIssueTextSnippets("gateway", [4, 5]);

    expect(searchIssueTextIds).toHaveBeenCalledWith("gateway");
    expect(fetchIssueTextSnippets).toHaveBeenCalledWith("gateway", [4, 5]);
  });

  it("rebuilds host failures as ApiError with status and problems", async () => {
    const problems = [{ path: "team", message: "Required" }];
    const importRuleText = vi
      .fn()
      .mockRejectedValue(new ApiError("1 problem needs fixing", 422, problems));
    const bus = loopback((req) => handleRpcRequest({ importRuleText }, req));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    const err = await transport.importRuleText("x", "").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, message: "1 problem needs fixing", problems });
  });

  it("keeps the conflict of a refused issue write", async () => {
    const conflict = { field: "title", current: "Theirs" } as const;
    const updateIssueTitle = vi.fn().mockRejectedValue(new ApiError("Changed.", 409, [], conflict));
    const bus = loopback((req) => handleRpcRequest({ updateIssueTitle }, req));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    const err = await transport.updateIssueTitle(1, 2, "Mine", "Old").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, conflict });
  });

  it("wraps the expected value so none differs from not sent", async () => {
    const calls: unknown[][] = [];
    const record = (...params: unknown[]) => {
      calls.push(params);
      return Promise.resolve({});
    };
    const bus = loopback((req) =>
      handleRpcRequest({ updateIssueMilestone: record, updateIssueWeight: record }, req),
    );
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    await transport.updateIssueMilestone(1, 2, 7, null);
    await transport.updateIssueWeight(1, 2, 3);
    await transport.updateIssueWeight(1, 2, 3, 4);

    expect(calls).toEqual([
      [1, 2, 7, { value: null }, null],
      [1, 2, 3, null, null],
      [1, 2, 3, { value: 4 }, null],
    ]);
  });

  it("reports unknown methods and plain errors as failures", async () => {
    const fetchRules = vi.fn().mockRejectedValue(new Error("boom"));
    const bus = loopback((req) => handleRpcRequest({ fetchRules }, req));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    await expect(transport.fetchRules()).rejects.toMatchObject({ status: 500, message: "boom" });
    await expect(transport.fetchDashboard()).rejects.toMatchObject({ status: 404 });
  });

  it("turns base64 upload results back into a Blob", async () => {
    const fetchIssueUpload = vi.fn().mockResolvedValue({
      base64: btoa(String.fromCharCode(137, 80, 78, 71)),
      contentType: "image/png",
    });
    const bus = loopback((req) => handleRpcRequest({ fetchIssueUpload }, req));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    const blob = await transport.fetchIssueUpload(3, "abc", "a.png");
    expect(blob.type).toBe("image/png");
    expect(blob.size).toBe(4);
    const bytes = await new Promise<Uint8Array>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.readAsArrayBuffer(blob);
    });
    expect(bytes).toEqual(new Uint8Array([137, 80, 78, 71]));
    expect(bus.requests[0].params).toEqual([3, "abc", "a.png", null]);
  });

  it("does not post when already aborted and ignores late replies after abort", async () => {
    const bus = loopback(() => new Promise(() => undefined));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    const done = new AbortController();
    done.abort();
    await expect(transport.fetchIssueDetail(1, 2, done.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(bus.requests).toHaveLength(0);

    const later = new AbortController();
    const pending = transport.previewRuleSet("a", { team: "x" } as never, later.signal);
    later.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(bus.requests[0].params).toEqual(["a", { team: "x" }]);
    bus.deliver({ kind: "insights-rpc-result", id: bus.requests[0].id, ok: true, result: {} });
  });

  it("ignores unrelated messages and fans out insights-event pushes", () => {
    const bus = loopback(() => new Promise(() => undefined));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);
    const seen: InsightsHostEvent[] = [];
    const unsubscribe = transport.subscribeHostEvents((e) => seen.push(e));

    bus.deliver("noise");
    bus.deliver({ kind: "something-else" });
    bus.deliver({ kind: "insights-event", event: { type: "sync", state: "completed" } });
    bus.deliver({ kind: "insights-event", event: { type: "theme", mode: "light" } });
    unsubscribe();
    bus.deliver({ kind: "insights-event", event: { type: "theme", mode: "dark" } });

    expect(seen).toEqual([
      { type: "sync", state: "completed" },
      { type: "theme", mode: "light" },
    ]);
  });
});

describe("BridgeRpc lifecycle", () => {
  afterEach(() => vi.useRealTimers());

  it("rejects with ApiError 504 when the host does not answer in time", async () => {
    vi.useFakeTimers();
    const bus = loopback(() => new Promise(() => undefined));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage, { timeoutMs: 5_000 });

    const pending = transport.fetchDashboard().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(5_000);

    const err = await pending;
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 504 });
  });

  it("uses a 60 s default timeout and clears the timer once answered", async () => {
    vi.useFakeTimers();
    const bus = loopback((req) => handleRpcRequest({ fetchRules: async () => ({}) }, req));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    await transport.fetchRules();
    expect(vi.getTimerCount()).toBe(0);

    const silent = loopback(() => new Promise(() => undefined));
    const slow = new VsCodeBridgeTransport(silent.post, silent.onMessage);
    const pending = slow.fetchDashboard().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pending).toMatchObject({ status: 504 });
  });

  it("removes the abort listener once a call settles", async () => {
    const bus = loopback((req) => handleRpcRequest({ fetchIssueDetail: async () => ({}) }, req));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");

    await transport.fetchIssueDetail(1, 2, controller.signal);

    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("dispose stops listening and fails waiting calls", async () => {
    const bus = loopback(() => new Promise(() => undefined));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);
    const seen: InsightsHostEvent[] = [];
    transport.subscribeHostEvents((e) => seen.push(e));
    const pending = transport.fetchDashboard().catch((e: unknown) => e);

    transport.dispose();

    expect(await pending).toMatchObject({ status: 503 });
    bus.deliver({ kind: "insights-event", event: { type: "theme", mode: "light" } });
    expect(seen).toEqual([]);
  });

  it("does not run inherited object members as RPC methods", async () => {
    const res = await handleRpcRequest(
      {},
      { kind: "insights-rpc", id: 1, method: "toString", params: [] },
    );
    expect(res).toMatchObject({ ok: false, error: { status: 404 } });
  });

  it("sends previewRuleImport with name and text", async () => {
    const previewRuleImport = vi.fn().mockResolvedValue({ problems: [], impact: null });
    const bus = loopback((req) => handleRpcRequest({ previewRuleImport }, req));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    await transport.previewRuleImport("a", "team: x\n");

    expect(previewRuleImport).toHaveBeenCalledWith("a", "team: x\n");
  });
});

describe("createBridgeHost", () => {
  it("prefixes host methods and exposes createBranch only when offered", async () => {
    const handlers = {
      "host.listProfiles": vi.fn().mockResolvedValue([{ id: "a", name: "Work", kind: "local" }]),
      "host.saveProfile": vi.fn().mockResolvedValue(undefined),
      "host.createBranch": vi.fn().mockResolvedValue("7-fix-login"),
    };
    const bus = loopback((req) => handleRpcRequest(handlers, req));
    const rpc = new BridgeRpc(bus.post, bus.onMessage);

    const host = createBridgeHost(rpc, { kind: "vscode", createBranch: true });
    await expect(host.listProfiles()).resolves.toHaveLength(1);
    await host.saveProfile({ id: "a", name: "Work", kind: "local" }, "glpat-1");
    expect(handlers["host.saveProfile"]).toHaveBeenCalledWith(
      { id: "a", name: "Work", kind: "local" },
      "glpat-1",
    );
    await expect(host.capabilities.createBranch?.(3, 7, "Fix login")).resolves.toBe("7-fix-login");

    expect(createBridgeHost(rpc, { kind: "desktop" }).capabilities.createBranch).toBeUndefined();
  });
});

describe("saveProfile write token", () => {
  it("sends the write token only when it is set: a string stores, null removes, absent keeps", async () => {
    const saveProfile = vi.fn().mockResolvedValue(undefined);
    const bus = loopback((req) => handleRpcRequest({ "host.saveProfile": saveProfile }, req));
    const host = createBridgeHost(new BridgeRpc(bus.post, bus.onMessage), { kind: "vscode" });
    const profile = { id: "a", name: "Work", kind: "local" } as const;

    await host.saveProfile(profile, "read", "write");
    await host.saveProfile(profile, undefined, null);
    await host.saveProfile(profile, "read");

    expect(saveProfile.mock.calls).toEqual([
      [profile, "read", "write"],
      [profile, null, null],
      [profile, "read"],
    ]);
  });
});

describe("GitLab token forwarding", () => {
  afterEach(() => clearGitLabToken());

  it("appends the webview's token as the last argument of every GitLab call", async () => {
    const calls: Record<string, unknown[]> = {};
    const record = (name: string) => async (...params: unknown[]) => {
      calls[name] = params;
      return name === "fetchIssueUpload" ? { base64: "", contentType: "image/png" } : {};
    };
    const NEW_ISSUE = {
      title: "New issue",
      description: "",
      labels: [],
      assignee_ids: [],
      milestone_id: null,
      due_date: null,
      weight: null,
    };
    const names = [
      "fetchGitLabUser",
      "fetchIssueDetail",
      "fetchIssueUpload",
      "fetchProjectLabels",
      "postIssueNote",
      "fetchIssueNotesBefore",
      "replyToIssueNote",
      "updateIssueNote",
      "deleteIssueNote",
      "toggleReaction",
      "updateIssueLabels",
      "fetchIssueEditState",
      "fetchProjectMembers",
      "fetchProjectMilestones",
      "fetchIssueTemplates",
      "fetchIssueTemplate",
      "createIssue",
      "fetchProjectMergeRequests",
      "fetchGroupEpics",
      "fetchMe",
      "fetchTodos",
      "markTodoDone",
      "previewIssueMarkdown",
      "updateIssueAssignees",
      "updateIssueMilestone",
      "updateIssueState",
      "updateIssueDueDate",
      "updateIssueTitle",
      "updateIssueWeight",
      "addIssueLink",
      "removeIssueLink",
      "addChildItem",
      "createChildTask",
      "removeChildItem",
      "updateIssueDescription",
      "syncProject",
    ];
    const bus = loopback((req) =>
      handleRpcRequest(Object.fromEntries(names.map((n) => [n, record(n)])), req),
    );
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);
    setGitLabToken("glpat-me");

    await transport.fetchGitLabUser();
    await transport.fetchIssueDetail(1, 2);
    await transport.fetchIssueUpload(1, "s", "f.png");
    await transport.fetchProjectLabels(1);
    await transport.postIssueNote(1, 2, "hi");
    await transport.fetchIssueNotesBefore(1, 2, "abc");
    await transport.replyToIssueNote(1, 2, "d1", "re");
    await transport.updateIssueNote(1, 2, 9, "edited");
    await transport.deleteIssueNote(1, 2, 9);
    await transport.toggleReaction(1, 2, { kind: "note", note_id: 9 }, "+1");
    await transport.updateIssueLabels(1, 2, ["a"], ["b"]);
    await transport.fetchIssueEditState(1, 2);
    await transport.fetchProjectMembers(1, "ad");
    await transport.fetchProjectMilestones(1);
    await transport.fetchIssueTemplates(1);
    await transport.fetchIssueTemplate(1, "Bug");
    await transport.createIssue(1, NEW_ISSUE);
    await transport.fetchProjectMergeRequests(1, "dark");
    await transport.fetchGroupEpics(1, "plat");
    await transport.fetchMe();
    await transport.fetchTodos();
    await transport.markTodoDone(7);
    await transport.previewIssueMarkdown(1, "# hi");
    await transport.updateIssueAssignees(1, 2, [5]);
    await transport.updateIssueMilestone(1, 2, null);
    await transport.updateIssueState(1, 2, "reopen");
    await transport.updateIssueDueDate(1, 2, "2030-05-06");
    await transport.updateIssueTitle(1, 2, "Renamed");
    await transport.updateIssueWeight(1, 2, null);
    await transport.addIssueLink(1, 2, 3, 4, "relates_to");
    await transport.removeIssueLink(1, 2, 55);
    await transport.addChildItem(1, 2, 6);
    await transport.createChildTask(1, 2, "New task");
    await transport.removeChildItem(1, 2, 6);
    await transport.updateIssueDescription(1, 2, "text", "2026-01-02T00:00:00.000Z");
    await transport.syncProject(1);

    expect(calls).toEqual({
      fetchGitLabUser: ["glpat-me"],
      fetchIssueDetail: [1, 2, "glpat-me"],
      fetchIssueUpload: [1, "s", "f.png", "glpat-me"],
      fetchProjectLabels: [1, "glpat-me"],
      postIssueNote: [1, 2, "hi", "glpat-me"],
      fetchIssueNotesBefore: [1, 2, "abc", "glpat-me"],
      replyToIssueNote: [1, 2, "d1", "re", "glpat-me"],
      updateIssueNote: [1, 2, 9, "edited", "glpat-me"],
      deleteIssueNote: [1, 2, 9, "glpat-me"],
      toggleReaction: [1, 2, { kind: "note", note_id: 9 }, "+1", "glpat-me"],
      updateIssueLabels: [1, 2, ["a"], ["b"], "glpat-me"],
      fetchIssueEditState: [1, 2, "glpat-me"],
      fetchProjectMembers: [1, "ad", "glpat-me"],
      fetchProjectMilestones: [1, "glpat-me"],
      fetchIssueTemplates: [1, "glpat-me"],
      fetchIssueTemplate: [1, "Bug", "glpat-me"],
      createIssue: [1, NEW_ISSUE, "glpat-me"],
      fetchProjectMergeRequests: [1, "dark", "glpat-me"],
      fetchGroupEpics: [1, "plat", "glpat-me"],
      fetchMe: ["glpat-me"],
      fetchTodos: ["glpat-me"],
      markTodoDone: [7, "glpat-me"],
      previewIssueMarkdown: [1, "# hi", "glpat-me"],
      updateIssueAssignees: [1, 2, [5], null, "glpat-me"],
      updateIssueMilestone: [1, 2, null, null, "glpat-me"],
      updateIssueState: [1, 2, "reopen", "glpat-me"],
      updateIssueDueDate: [1, 2, "2030-05-06", null, "glpat-me"],
      updateIssueTitle: [1, 2, "Renamed", null, "glpat-me"],
      updateIssueWeight: [1, 2, null, null, "glpat-me"],
      addIssueLink: [1, 2, 3, 4, "relates_to", "glpat-me"],
      removeIssueLink: [1, 2, 55, "glpat-me"],
      addChildItem: [1, 2, 6, "glpat-me"],
      createChildTask: [1, 2, "New task", "glpat-me"],
      removeChildItem: [1, 2, 6, "glpat-me"],
      updateIssueDescription: [1, 2, "text", "2026-01-02T00:00:00.000Z", "glpat-me"],
      syncProject: [1, "glpat-me"],
    });
  });

  it("sends null when the webview has no token, and an explicit user token wins", async () => {
    const fetchGitLabUser = vi.fn().mockResolvedValue({});
    const bus = loopback((req) => handleRpcRequest({ fetchGitLabUser }, req));
    const transport = new VsCodeBridgeTransport(bus.post, bus.onMessage);

    await transport.fetchGitLabUser();
    await transport.fetchGitLabUser("typed");

    expect(fetchGitLabUser).toHaveBeenNthCalledWith(1, null);
    expect(fetchGitLabUser).toHaveBeenNthCalledWith(2, "typed");
  });
});

describe("createBridgeHost saveTextFile", () => {
  it("is offered only when the host provides it", async () => {
    const saveTextFile = vi.fn().mockResolvedValue(true);
    const bus = loopback((req) => handleRpcRequest({ "host.saveTextFile": saveTextFile }, req));
    const rpc = new BridgeRpc(bus.post, bus.onMessage);

    const host = createBridgeHost(rpc, { kind: "vscode", saveTextFile: true });
    await expect(host.capabilities.saveTextFile?.("default.yaml", "team: x\n")).resolves.toBe(true);
    expect(saveTextFile).toHaveBeenCalledWith("default.yaml", "team: x\n");
    expect(createBridgeHost(rpc, { kind: "vscode" }).capabilities.saveTextFile).toBeUndefined();
  });
});

describe("createBridgeHost openExternal", () => {
  it("is offered only when the host provides it", async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const bus = loopback((req) => handleRpcRequest({ "host.openExternal": openExternal }, req));
    const rpc = new BridgeRpc(bus.post, bus.onMessage);

    const host = createBridgeHost(rpc, { kind: "vscode", openExternal: true });
    await host.capabilities.openExternal?.("https://g.example.com/i/5");
    expect(openExternal).toHaveBeenCalledWith("https://g.example.com/i/5");
    expect(createBridgeHost(rpc, { kind: "vscode" }).capabilities.openExternal).toBeUndefined();
  });
});
