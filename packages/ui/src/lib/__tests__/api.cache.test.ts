import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearGitLabCache,
  fetchGitLabUser,
  fetchIssueTemplates,
  fetchProjectLabels,
  fetchProjectMembers,
  fetchProjectMilestones,
  getTransport,
  setTransport,
} from "../api";
import { HttpTransport } from "../transport";

const original = getTransport();
const transport = new HttpTransport();
const labels = vi.spyOn(transport, "fetchProjectLabels");
const members = vi.spyOn(transport, "fetchProjectMembers");
const milestones = vi.spyOn(transport, "fetchProjectMilestones");
const templates = vi.spyOn(transport, "fetchIssueTemplates");
const user = vi.spyOn(transport, "fetchGitLabUser");

beforeEach(() => {
  vi.useFakeTimers();
  labels.mockReset().mockResolvedValue([]);
  members.mockReset().mockResolvedValue([]);
  milestones.mockReset().mockResolvedValue([]);
  templates.mockReset().mockResolvedValue([]);
  user.mockReset().mockResolvedValue({ name: "Me", username: "me", avatar_url: null, web_url: null, scopes: null });
  setTransport(transport);
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  setTransport(original);
});

describe("GitLab picker cache", () => {
  it("shares one in-flight request between concurrent callers", async () => {
    await Promise.all([fetchProjectLabels(1), fetchProjectLabels(1)]);
    expect(labels).toHaveBeenCalledTimes(1);
  });

  it("serves within five minutes and refetches after", async () => {
    await fetchProjectMilestones(1);
    vi.advanceTimersByTime(4 * 60 * 1000);
    await fetchProjectMilestones(1);
    expect(milestones).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61 * 1000);
    await fetchProjectMilestones(1);
    expect(milestones).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failed request", async () => {
    templates.mockRejectedValueOnce(new Error("boom"));
    await expect(fetchIssueTemplates(1)).rejects.toThrow("boom");
    await fetchIssueTemplates(1);
    expect(templates).toHaveBeenCalledTimes(2);
  });

  it("keys by project, trimmed query and token", async () => {
    await fetchProjectMembers(1, " ada ");
    await fetchProjectMembers(1, "ada");
    expect(members).toHaveBeenCalledTimes(1);
    await fetchProjectMembers(1, "");
    await fetchProjectMembers(2, "ada");
    expect(members).toHaveBeenCalledTimes(3);
    localStorage.setItem("insights_gitlab_token", "other");
    await fetchProjectMembers(1, "ada");
    expect(members).toHaveBeenCalledTimes(4);
  });

  it("shares only the in-flight user request, never a resolved one", async () => {
    await Promise.all([fetchGitLabUser("a"), fetchGitLabUser("a")]);
    expect(user).toHaveBeenCalledTimes(1);
    await fetchGitLabUser("a");
    expect(user).toHaveBeenCalledTimes(2);
    await fetchGitLabUser("b");
    expect(user).toHaveBeenCalledTimes(3);
    user.mockRejectedValueOnce(new Error("401"));
    await expect(fetchGitLabUser("c")).rejects.toThrow("401");
    await fetchGitLabUser("c");
    expect(user).toHaveBeenCalledTimes(5);
  });

  it("clears on request", async () => {
    await fetchProjectLabels(1);
    clearGitLabCache();
    await fetchProjectLabels(1);
    expect(labels).toHaveBeenCalledTimes(2);
  });
});
