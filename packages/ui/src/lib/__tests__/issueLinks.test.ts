import { describe, expect, it } from "vitest";
import { issueUrlKey, resolveIssueLink } from "../issueLinks";
import type { IssueItem } from "../types";

const item = (id: number, web_url: string | null) => ({ id, web_url }) as unknown as IssueItem;

function anchor(href: string, attrs: Record<string, string> = {}): HTMLAnchorElement {
  const a = document.createElement("a");
  a.setAttribute("href", href);
  for (const [name, value] of Object.entries(attrs)) a.setAttribute(name, value);
  return a;
}

describe("issueUrlKey", () => {
  it("treats issues and work items alike and ignores query, hash and a trailing slash", () => {
    const key = issueUrlKey("https://gl.example.com/g/p/-/issues/7");
    expect(key).not.toBeNull();
    expect(issueUrlKey("https://gl.example.com/g/p/-/work_items/7")).toBe(key);
    expect(issueUrlKey("https://gl.example.com/g/p/-/issues/7/?a=1#note_2")).toBe(key);
  });

  it("separates projects, iids and hosts", () => {
    const key = issueUrlKey("https://gl.example.com/g/p/-/issues/7");
    expect(issueUrlKey("https://gl.example.com/g/other/-/issues/7")).not.toBe(key);
    expect(issueUrlKey("https://gl.example.com/g/p/-/issues/8")).not.toBe(key);
    expect(issueUrlKey("https://other.example.com/g/p/-/issues/7")).not.toBe(key);
  });

  it("ignores the case of the project path", () => {
    expect(issueUrlKey("https://gl.example.com/Group/Project/-/issues/7")).toBe(
      issueUrlKey("https://gl.example.com/group/project/-/issues/7"),
    );
  });

  it("keeps a subpath of a GitLab hosted below a prefix", () => {
    expect(issueUrlKey("https://example.com/gitlab/g/p/-/issues/7")).not.toBe(
      issueUrlKey("https://example.com/g/p/-/issues/7"),
    );
    expect(issueUrlKey("https://example.com/gitlab/g/p/-/work_items/7")).toBe(
      issueUrlKey("https://example.com/gitlab/g/p/-/issues/7"),
    );
  });

  it("is null for anything that is not an issue URL", () => {
    for (const href of [
      "https://gl.example.com/g/p/-/merge_requests/7",
      "https://gl.example.com/g/p/-/issues",
      "https://gl.example.com/g/p/-/issues/7/edit",
      "not a url",
    ]) {
      expect(issueUrlKey(href), href).toBeNull();
    }
  });
});

describe("resolveIssueLink", () => {
  const issues = [
    item(1, "https://gl.example.com/g/p/-/issues/7"),
    item(2, "https://gl.example.com/g/other/-/issues/7"),
    item(3, "https://gl.example.com/g/p/-/work_items/9"),
    item(4, null),
  ];

  it("does not match the same iid in another project", () => {
    expect(resolveIssueLink(anchor("https://gl.example.com/g/other/-/issues/7"), issues)?.id).toBe(2);
    expect(resolveIssueLink(anchor("https://gl.example.com/g/third/-/issues/7"), issues)).toBeNull();
  });

  it("matches a differing case and the other URL kind", () => {
    expect(resolveIssueLink(anchor("https://gl.example.com/G/P/-/work_items/7"), issues)?.id).toBe(1);
    expect(resolveIssueLink(anchor("https://gl.example.com/g/p/-/issues/9"), issues)?.id).toBe(3);
  });

  it("prefers data-issue, and falls back to the URL when that id is not in the data", () => {
    expect(resolveIssueLink(anchor("https://gl.example.com/g/p/-/issues/9", { "data-issue": "1" }), issues)?.id).toBe(1);
    expect(resolveIssueLink(anchor("https://gl.example.com/g/p/-/issues/9", { "data-issue": "99" }), issues)?.id).toBe(3);
    expect(resolveIssueLink(anchor("https://gl.example.com/g/p/-/issues/9", { "data-issue": "x" }), issues)?.id).toBe(3);
  });

  it("is null for a link that is not an issue", () => {
    expect(resolveIssueLink(anchor("https://gl.example.com/g/p/-/merge_requests/7"), issues)).toBeNull();
  });
});
