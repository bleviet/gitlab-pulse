# How to edit an issue from Pulse

For: people who use the issue panel (the drawer) and want to change an issue
without leaving Pulse.

This solves: changing the labels, assignees, milestone or description of an
issue, and understanding why a change is refused or shortened.

## What you need

- A GitLab personal access token with the `api` scope. In the drawer, enter it
  under **Connect GitLab account**. Without a token, the drawer is read-only.
  See [Security in plain words](../explanation/security-in-plain-words.md).
- Edit rights in the project. GitLab decides what your token may change. If it
  refuses, Pulse shows `GitLab denied this action for your account.`
- A Pulse server that supports editing. The Node server does. A server that
  still runs the older Python image does not, and the drawer then shows only
  **Edit labels**. A Local profile in VS Code or the desktop app always
  supports it. A Remote profile supports it when the server it points to does.

No admin login is needed. Pulse never uses the server's read-only token for an
edit, only your token (or the server's `GITLAB_DEFAULT_USER_TOKEN` on a private
single-user server).

Every edit is made in GitLab as you. After a successful edit Pulse updates that
one project, so the table and the board follow within moments.

Only one editor is open at a time. Opening another closes the first.

## Labels

1. Open an issue and click **Edit labels**.
2. Tick the labels you want and untick the ones you do not. Use the filter box
   to find a label.
3. Click **Apply**. Pulse sends only what changed.

### Scoped labels

A label like `type::bug` is a scoped label. The part before the last `::` is
the scope (`type`), the part after it is the value (`bug`). For `a::b::c` the
scope is `a::b` and the value is `c`. Pulse shows a scoped label in two parts,
as GitLab does: the scope on the label's colour, the value next to it with the
label's colour as the frame. A screen reader reads it as `type: bug`.

An issue keeps one label per scope. When you tick `type::bug` while
`type::feature` is ticked, `type::feature` is unticked, and the picker shows
`replaces type::feature` next to the labels that would swap. Both changes go to
GitLab in the same update. Pulse does this on every GitLab plan. GitLab itself
enforces one label per scope only on its paid plans.

A name with an empty part (`::bug` or `type::`) is an ordinary label.

## Assignees

1. Click **Edit assignees**.
2. Type part of a name or username to search the project's members. Members
   from the project's groups are included. Blocked users are not listed.
3. Tick one or more people. Untick everyone to unassign.
4. Click **Save**.

How many assignees an issue can have depends on your GitLab plan. GitLab Free
allows one. If you pick two, GitLab saves only one, and Pulse says
`GitLab kept 1 of 2 assignees. Your GitLab plan may allow only one assignee per
issue.` The panel always shows what GitLab saved. Premium and Ultimate keep all
of them.

The list shows the first 300 members that match. Type more of the name to
narrow it.

## Milestone

1. Click **Edit milestone**.
2. Choose a milestone, or **No milestone** to clear it. Active milestones come
   first, sorted by due date, then closed ones. Milestones of the project's
   parent groups are listed too and marked `group`.
3. Click **Save**.

## Description

1. Click **Edit description**. The box holds the description as Markdown, the
   text you would type in GitLab.
2. Change it. Click **Preview** to see it as GitLab will render it, including
   issue references and task lists. Pulse asks GitLab to render it, so the
   preview matches what you will see in GitLab. Click **Edit** to go back.
3. Click **Save**, or **Cancel** to throw the draft away.

### When someone else changed the issue

Pulse remembers when the issue last changed in GitLab at the moment you start
editing. When you save, it checks that time again. If the issue changed in
between, even by someone adding a label, nothing is saved and you see:

```text
This issue was changed in GitLab since you opened it. Reload to see the latest version.
```

Your draft stays in the box. Copy it if it is long, then click **Reload**. Pulse
loads the issue again and closes the editor. Open the editor again and redo the
edit on top of the new text.

A comment or label change you make yourself in Pulse while the editor is open
does not trigger this message. Pulse follows the new time as long as the
description is unchanged in GitLab.

The check cannot see an edit made in the very moment between the check and the
save. GitLab offers no way to make that part atomic.

## If something goes wrong

| Message | What to do |
|---|---|
| `A personal GitLab access token is required for this action.` | Connect your token in the drawer. |
| `GitLab rejected the access token.` | The token expired or was revoked. Disconnect and connect again. |
| `GitLab denied this action for your account.` | Your role in the project does not allow this change. |
| `Not found in GitLab.` | The issue or project no longer exists, or your token cannot see it. |
| `GitLab request failed.` | GitLab refused the change or could not be reached. Try again, or make the change in GitLab. |
| `This issue was changed in GitLab since you opened it. Reload to see the latest version.` | See [When someone else changed the issue](#when-someone-else-changed-the-issue). |
| No **Edit assignees**, **Edit milestone** or **Edit description** | The server does not support editing (the older Python image), or the token is missing. See [What you need](#what-you-need). |
