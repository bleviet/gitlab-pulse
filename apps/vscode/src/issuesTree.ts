import * as vscode from "vscode";

import { groupIssues } from "./issueGroups";
import type { IssueGroup } from "./issueGroups";
import type { DashboardPayload, IssueItem } from "./shared";

export const OPEN_ISSUE_COMMAND = "insightsForGitLab.openIssue";

type Node = { type: "group"; group: IssueGroup } | { type: "issue"; group: IssueGroup["id"]; issue: IssueItem };

export class IssuesTreeProvider implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private groups: IssueGroup[] = [];

  update(payload: DashboardPayload | null, username: string | null): void {
    this.groups = payload === null ? [] : groupIssues(payload, username);
    this.changed.fire();
  }

  getChildren(node?: Node): Node[] {
    if (node === undefined) return this.groups.map((group) => ({ type: "group", group }));
    if (node.type === "issue") return [];
    return node.group.issues.map((issue) => ({ type: "issue", group: node.group.id, issue }));
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.type === "group") {
      const item = new vscode.TreeItem(
        `${node.group.label} (${node.group.issues.length})`,
        node.group.issues.length > 0
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.None,
      );
      item.id = `group:${node.group.id}`;
      return item;
    }
    const { issue } = node;
    const item = new vscode.TreeItem(`#${issue.iid} ${issue.title}`);
    item.id = `${node.group}:${issue.id}`;
    item.description = issue.stage;
    item.tooltip = `#${issue.iid} ${issue.title}\n${issue.stage} · ${issue.priority || "No priority"}`;
    item.command = { command: OPEN_ISSUE_COMMAND, title: "Open Issue", arguments: [issue.id] };
    return item;
  }
}
