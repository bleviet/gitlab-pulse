# How to ask an AI assistant about your issues

For: people who want an AI assistant (Claude Code, GitHub Copilot in VS Code,
and other tools that speak MCP) to search and answer questions about the issues
Insights has synced.

This solves: letting an assistant read your Insights data without giving it access
to GitLab.

## What it is

Insights can act as an MCP server (Model Context Protocol). The assistant calls five
tools: `search_issues`, `get_issue`, `list_attention`, `summarize` and
`list_values`.

- **Read-only.** There is no tool that changes anything.
- **GitLab-free by design.** The tools answer only from Insights' own data (the
  dashboard and the local SQLite database). They never call GitLab and need no
  GitLab token, so the assistant can only see what Insights already stored.
- **As fresh as the last sync.** Every answer includes `synced_at`. If you need
  newer data, sync first (see [Sync and run a full check](sync-and-full-check.md)).
- **No comments.** Insights does not sync comments, so the assistant cannot read
  them. Descriptions are included.

The desktop app does not offer this. Use the server or the VS Code extension.

## In VS Code

1. Install the extension and make a profile active (see
   [Manage profiles](manage-profiles.md)).
2. Open the Command Palette and run **MCP: List Servers**, or open the
   **MCP SERVERS** section of the Extensions view. **Insights for GitLab** is listed.
3. Start it and, if asked, trust it. Then use agent mode in Chat.

What the server points at depends on the active profile:

- **Local profile:** the extension starts a small server on `127.0.0.1` on a random port,
  protected by a secret that changes each time VS Code starts. Only programs on
  your computer can reach it, and only VS Code knows the secret.
- **Remote profile:** it connects to `<server URL>/mcp`.
- **No profile:** no server is offered.

When you switch profiles, the editor refreshes the server.

## On the server

The Node server answers MCP at `<server>/mcp`, for example
`https://insights.example.com/mcp`. There is nothing to configure.

Claude Code:

```bash
claude mcp add --transport http insights-for-gitlab https://insights.example.com/mcp
```

VS Code, in `.vscode/mcp.json` (or the user `mcp.json`):

```json
{
  "servers": {
    "insights-for-gitlab": {
      "type": "http",
      "url": "https://insights.example.com/mcp"
    }
  }
}
```

**Who can use it.** `/mcp` has the same exposure as the dashboard: anyone who can
open the dashboard can query it. Confidential issue descriptions are included,
as they are in the dashboard search. Run the server only where that is
acceptable, for example on a trusted network or behind your own access control.
Requests that carry an `Origin` header, which is what browsers send, are refused
unless the administrator lists the origin in `INSIGHTS_MCP_ALLOWED_ORIGINS`
(comma-separated). Assistants and command-line clients send none, so they are not
affected. This stops web pages from using your browser to reach a server on your
network.

## Example questions

- "Which open issues mention the gateway timeout?"
- "What is in the Review stage and not assigned to anyone?"
- "Summarise milestone 2026-Q1: how many are open, stale or overdue?"
- "Show issue 42 in project 7 with its parent and children."
- "Which issues need attention this week, and why?"
- "List the teams and milestones, then count open issues per team."

## Limits

- Answers show the data as of the last sync (`synced_at`).
- Search follows the dashboard search box: `~bug` or `priority::1` is an exact
  label, other words are substring matches over title, stage, priority,
  contexts, milestone and assignee, and descriptions are searched too. There is
  no fuzzy matching.
- Results are capped at 100 issues per call, and the search text at 500 characters.
