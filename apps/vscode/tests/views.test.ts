import { describe, expect, it } from "vitest";

import { branchName } from "../src/branch";
import { buildHtml, contentSecurityPolicy } from "../src/html";
import { groupIssues } from "../src/issueGroups";
import { IssuesTreeProvider } from "../src/issuesTree";
import type { DashboardPayload, IssueItem } from "../src/shared";
import { formatStatus } from "../src/statusText";

const NOW = Date.parse("2025-03-01T12:00:00.000Z");
const minutesAgo = (m: number): string => new Date(NOW - m * 60_000).toISOString();

function issue(id: number, overrides: Partial<IssueItem> = {}): IssueItem {
  return {
    id,
    iid: id,
    project_id: 1,
    title: `Issue ${id}`,
    state: "opened",
    created_at: "2025-01-01T00:00:00.000Z",
    updated_at: `2025-02-0${id}T00:00:00.000Z`,
    closed_at: null,
    labels: [],
    contexts: [],
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: "",
    milestone: null,
    milestone_id: null,
    milestone_due_date: null,
    milestone_start_date: null,
    age_days: 10,
    cycle_time: null,
    is_stale: false,
    issue_type: null,
    impact: null,
    priority: "",
    priority_rank: null,
    team: null,
    stage: "Review",
    stage_type: null,
    stage_order: 0,
    days_in_stage: 1,
    quality_signals: [],
    quality_hints: [],
    ...overrides,
  };
}

function payload(issues: IssueItem[]): DashboardPayload {
  return { issues } as DashboardPayload;
}

describe("status bar text", () => {
  it("shows the age of the last sync", () => {
    expect(formatStatus({ kind: "idle", lastSyncAt: minutesAgo(4) }, NOW).text).toBe("$(pulse) Insights · 4m ago");
    expect(formatStatus({ kind: "idle", lastSyncAt: minutesAgo(0) }, NOW).text).toBe("$(pulse) Insights · just now");
    expect(formatStatus({ kind: "idle", lastSyncAt: minutesAgo(60 * 5) }, NOW).text).toBe("$(pulse) Insights · 5h ago");
    expect(formatStatus({ kind: "idle", lastSyncAt: null }, NOW).text).toBe("$(pulse) Insights · Not synced");
  });

  it("shows sync progress with a spinner", () => {
    expect(formatStatus({ kind: "syncing", done: 2, total: 3 }, NOW).text).toBe("$(sync~spin) Insights · Syncing 2/3");
    expect(formatStatus({ kind: "syncing" }, NOW).text).toBe("$(sync~spin) Insights · Syncing…");
  });

  it("labels remote, error, and unconfigured states", () => {
    expect(formatStatus({ kind: "remote" }, NOW).text).toBe("$(pulse) Insights · Remote");
    expect(formatStatus({ kind: "error", lastSyncAt: minutesAgo(30) }, NOW).text).toBe(
      "$(warning) Insights · Sync error · 30m ago",
    );
    expect(formatStatus({ kind: "none" }, NOW).text).toBe("$(pulse) Insights · Set up");
    const unavailable = formatStatus({ kind: "unavailable", reason: "node:sqlite is missing" }, NOW);
    expect(unavailable.text).toContain("Unavailable");
    expect(unavailable.tooltip).toBe("node:sqlite is missing");
  });
});

describe("issue tree grouping", () => {
  const issues = [
    issue(1, { assignee: "Ada", priority: "P1", priority_rank: 0 }),
    issue(2, { assignee: "bob", is_stale: true }),
    issue(3, { assignee: "ada", quality_signals: ["STALE_WITHOUT_UPDATE"], priority: "Urgent" }),
    issue(4, { assignee: "ada", state: "closed", priority_rank: 0, is_stale: true }),
    issue(5, { priority: "P2", priority_rank: 1 }),
  ];

  it("groups open issues and sorts each group by latest update", () => {
    const groups = groupIssues(payload(issues), "ada");
    expect(groups.map((g) => g.label)).toEqual(["Assigned to Me", "Priority 1 / Urgent", "Stale Issues"]);
    expect(groups[0]?.issues.map((i) => i.id)).toEqual([3, 1]);
    expect(groups[1]?.issues.map((i) => i.id)).toEqual([3, 1]);
    expect(groups[2]?.issues.map((i) => i.id)).toEqual([3, 2]);
  });

  it("leaves out Assigned to Me when the GitLab user is unknown", () => {
    expect(groupIssues(payload(issues), null).map((g) => g.id)).toEqual(["priority", "stale"]);
  });

  it("builds tree items that open the dashboard at the issue", () => {
    const tree = new IssuesTreeProvider();
    tree.update(payload(issues), "ada");

    const [assigned] = tree.getChildren();
    if (!assigned) throw new Error("no group");
    expect(tree.getTreeItem(assigned).label).toBe("Assigned to Me (2)");
    const [first] = tree.getChildren(assigned);
    if (!first) throw new Error("no issue");
    const item = tree.getTreeItem(first);
    expect(item.label).toBe("#3 Issue 3");
    expect(item.command).toMatchObject({ command: "insightsForGitLab.openIssue", arguments: [3] });
    expect(tree.getChildren(first)).toEqual([]);

    tree.update(null, null);
    expect(tree.getChildren()).toEqual([]);
  });
});

describe("branch names", () => {
  it("slugifies the title after the issue number", () => {
    expect(branchName(126, "Showcase: images & Mermaid diagrams")).toBe("126-showcase-images-mermaid-diagrams");
    expect(branchName(7, "  Ünïcode — dashes!! ")).toBe("7-unicode-dashes");
  });

  it("cuts long titles at a word and falls back to the number", () => {
    const name = branchName(9, "a very long title that keeps going on and on and on forever and ever");
    expect(name).toBe("9-a-very-long-title-that-keeps-going-on-and-on-and");
    expect(name.length).toBeLessThanOrEqual(2 + 50);
    expect(branchName(3, "!!!")).toBe("3");
    expect(branchName(4, "x".repeat(80))).toBe(`4-${"x".repeat(50)}`);
  });
});

describe("webview html", () => {
  const template = `<!doctype html><html><head>
<link rel="icon" href="./static/logo.svg?v=3" />
<script>inline()</script>
<script type="module" crossorigin src="./assets/index-abc.js"></script>
<link rel="stylesheet" crossorigin href="./assets/index.css">
<link rel="icon" href="https://example.com/x.png">
</head><body><div id="root"></div></body></html>`;
  const html = (search: string | null) =>
    buildHtml({
      template,
      nonce: "N0NCE",
      cspSource: "https://csp.test",
      toUri: (path) => `https://res.test/${path}`,
      search,
    });

  it("rewrites relative asset URLs through the webview resource mapper and keeps absolute ones", () => {
    const out = html(null);
    expect(out).toContain('href="https://res.test/static/logo.svg?v=3"');
    expect(out).toContain('src="https://res.test/assets/index-abc.js"');
    expect(out).toContain('href="https://res.test/assets/index.css"');
    expect(out).toContain('href="https://example.com/x.png"');
  });

  it("marks the html element as the VS Code host so the font size follows editor.fontSize", () => {
    expect(html(null)).toContain('<html data-insights-host="vscode">');
  });

  it("puts a nonce on every script and a strict CSP first in the head", () => {
    const out = html(null);
    expect(out.match(/<script nonce="N0NCE"/g)).toHaveLength(2);
    expect(out).toContain(`<head>\n    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy("https://csp.test", "N0NCE")}" />`);
    const csp = contentSecurityPolicy("https://csp.test", "N0NCE");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("img-src https://csp.test https: data: blob:");
    expect(csp).toContain("script-src 'nonce-N0NCE' https://csp.test");
    expect(csp).not.toContain("script-src 'unsafe");
  });

  it("hands the initial search to the SPA", () => {
    expect(html("?issue=42")).toContain('data-insights-search="?issue=42"');
    expect(html('?a="x"')).toContain('data-insights-search="?a=&quot;x&quot;"');
    expect(html(null)).toContain("<body");
    expect(html(null)).not.toContain("data-insights-search");
  });

  it("hands the webview root to the SPA so runtime-built asset URLs resolve", () => {
    expect(html(null)).toContain('<body data-insights-asset-base="https://res.test/">');
    expect(html("?issue=42")).toContain(
      '<body data-insights-asset-base="https://res.test/" data-insights-search="?issue=42">',
    );
  });
});
