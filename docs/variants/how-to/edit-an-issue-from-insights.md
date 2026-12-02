# How to edit an issue from Insights

For: people who use the issue panel (the drawer) and want to change an issue
without leaving Insights.

This solves: creating an issue, changing the title, labels, assignees, milestone, due date, weight, state,
description, linked items or child items of an issue, replying to, editing and deleting comments,
loading older activity, and understanding why a change is refused or shortened.

## What you need

- A GitLab personal access token with the `api` scope. In the drawer, enter it
  under **Connect GitLab account**. Without a token, the drawer is read-only. In
  a Local profile in VS Code or the desktop app, you can instead save it as the
  profile's write token (see [Manage profiles](manage-profiles.md#read-token-and-write-token)).
  See [Security in plain words](../explanation/security-in-plain-words.md).
- Edit rights in the project. GitLab decides what your token may change. If it
  refuses, Insights shows `GitLab denied this action for your account.`
- An Insights server that supports editing. The Node server does. A server from
  before the TypeScript server does not, and the drawer then shows only
  **Edit labels**. A Local profile in VS Code or the desktop app always
  supports it. A Remote profile supports it when the server it points to does.

No admin login is needed. Insights never uses the server's read-only token for an
edit, only your token (or the server's `GITLAB_DEFAULT_USER_TOKEN` on a private
single-user server).

Every edit is made in GitLab as you. After a successful edit Insights updates that
one project, so the table and the board follow within moments.

Only one editor is open at a time. Opening another closes the first.

## Open linked issues without leaving the drawer

A link to another issue or work item that Insights has in its data, in the
description, a comment or the activity, opens that issue in the drawer. A
**Back** button (also Alt+Left) in the drawer header returns to the issue you
came from. Ctrl, Cmd, Shift or middle click still opens the link in GitLab, and
so does a link to an issue Insights does not track.

## Create an issue

**New issue** in the top bar opens GitLab's form in a dialog. It needs the same
token as an edit (a personal access token with the `api` scope) and the right
to create issues in the project. Where the Insights server or your profile cannot
write, GitLab's or Insights' message appears in the form.

1. Choose the **Project**. The list holds the projects that have issues in the
   dashboard; with one project it is chosen for you. Changing the project
   clears the labels, assignees and milestone, because they belong to the
   project, and loads that project's templates.
2. Pick a **Template** (the issue templates in the project's
   `.gitlab/issue_templates`), or **No template**. A template named `Default`,
   in any case, is chosen for you and fills the description, as in GitLab. A
   template replaces the description. If you have already typed a description
   that is not the last template, Insights asks before it replaces it.
3. Type the **Title**: 1 to 255 characters, trimmed. **Create issue** stays off
   until there is a title and a project.
4. Write the **Description** in Markdown, with the same toolbar, Preview tab and
   `@`, `%`, `~`, `#` suggestions as the description editor of an issue. Images
   cannot be uploaded from this form yet.
5. Optionally tick **Labels** and **Assignees** (search the project's members),
   and choose the **Milestone**, **Due date** and **Weight**. Weight is a GitLab
   Premium field; GitLab Free ignores it. Insights cannot tell before the issue
   exists whether your GitLab has weights, so the field is always shown.
6. Click **Create issue**.

If GitLab refuses the issue (for example a milestone it does not accept), the
message appears in the form and everything you typed stays. When it succeeds the
dialog closes, Insights updates that project, and the new issue opens in the drawer.
If your rules or the project's tracking leave the issue out of the dashboard, a
notice with a link to the issue in GitLab appears under the top bar instead.

Closing the dialog with Escape, **Cancel** or a click outside it asks
**Discard what you typed?** when the title or a description you wrote is not
empty. A description that is still the unchanged template does not count.

## Title

1. Click the pencil next to the title in the drawer header (**Edit title**).
   The title turns into a text field with the current title.
2. Type the new title, then press Enter or click **Save**. Press Escape or
   click **Cancel** to close the editor without a change.

**Save** stays off while the field is empty or equals the current title. Insights
trims the text, and GitLab titles are 1 to 255 characters. If GitLab refuses
the change, the message appears under the field and the editor stays open. The
header shows the new title as soon as GitLab has saved it.

## Labels

1. Open an issue and click **Edit labels**.
2. Tick the labels you want and untick the ones you do not. Use the filter box
   to find a label.
3. Click **Apply**. Insights sends only what changed.

### Scoped labels

A label like `type::bug` is a scoped label. The part before the last `::` is
the scope (`type`), the part after it is the value (`bug`). For `a::b::c` the
scope is `a::b` and the value is `c`. Insights shows a scoped label in two parts,
as GitLab does: the scope on the label's colour, the value next to it with the
label's colour as the frame. A screen reader reads it as `type: bug`.

Insights sends the labels as you chose them. Ticking `type::bug` does not untick
`type::feature`, and Insights does not remove any label you did not untick. GitLab
decides what happens to several labels of one scope: GitLab Free keeps them
all, while the paid plans keep one label per scope.

Insights treats a name with an empty part (`::bug` or `type::`) as an ordinary
label. GitLab's own pattern treats `type::` as scoped, so such a label can look
different in GitLab.

## Assignees

1. Click **Edit assignees**.
2. Type part of a name or username to search the project's members. Members
   from the project's groups are included. Blocked users are not listed.
3. Tick one or more people. Untick everyone to unassign.
4. Click **Save**.

How many assignees an issue can have depends on your GitLab plan. GitLab Free
allows one and keeps the first one it is sent. Insights sends the people you newly
ticked first, so on Free a change of assignee keeps the new person. If you pick
two, GitLab saves only one, and Insights says `GitLab kept 1 of 2 assignees
(@name). Your GitLab plan may allow only one assignee per issue.` The panel
always shows what GitLab saved. Premium and Ultimate keep all
of them.

The list shows the first 300 members that match. Type more of the name to
narrow it.

## Milestone

1. Click **Edit milestone**.
2. Choose a milestone, or **No milestone** to clear it. Active milestones come
   first, sorted by due date, then closed ones. Milestones of the project's
   parent groups are listed too and marked `group`.
3. Click **Save**.

## Due date

1. Click **Edit due date**. The row shows the current date, or `None`.
2. Pick a date, then click **Apply**, or click **Clear** to remove the date.
   **Cancel** closes the editor without a change.

## Weight

The **Weight** row appears only when your GitLab sends a weight for the issue.
Weight is a paid-plan feature, so on GitLab Free the row is not shown.

1. Click **Edit weight**. The row shows the current weight, or `None`.
2. Type a whole number of 0 or more, then click **Apply**, or click **Clear**
   to remove the weight. **Cancel** closes the editor without a change.

## Close or reopen

Next to **Comment** in the comment box there is a **Close issue** button, or
**Reopen issue** when the issue is closed. Click it. The change is made at
once, without a confirmation, and the state badge in the drawer header changes
with it; the board updates when Insights has synced the project.

If you have typed a comment, the button reads **Comment & close issue** (or
**Comment & reopen issue**). Insights posts the comment first and then changes
the state. If GitLab refuses the state change, the comment stays posted and
the message says so.

## Activity

The Activity section is a timeline of the comments and of the changes made to
the issue: labels added or removed, the milestone changed, the issue closed or
reopened (with the merge request that closed it, if any), and GitLab's system
notes. Labels changed in one edit appear as one line, for example `added ~ui
~p1 labels and removed ~old label`. Comments show the author's initials, name,
`@username`, how long ago they were written (hover for the exact date) and an
**Author** badge when the author opened the issue.

Choose **All activity**, **Comments only** or **History only**, and **Oldest
first** or **Newest first**. Insights remembers both choices in this browser. With
**Newest first** the comment box moves to the top of the section.

If GitLab could not return the change history, the timeline shows the comments
and system notes and the line `Some history could not be loaded.`

### Reply to a thread

Comments of one thread are shown together: the first comment, and the replies
indented under it in the same card. Click **Reply** (`Reply to thread`) under a
thread, write the reply (the box works like the comment box, with suggestions, a
**Preview** tab and Ctrl/Cmd+Enter) and click **Reply**. **Cancel** closes the
box. If GitLab refuses the reply, the box stays open with GitLab's message.

### Edit or delete your own comment

Your own comments have a pencil (`Edit comment`) and a trash (`Delete comment`)
button. Insights shows them on the comments GitLab says your token may change:
your own, and others' too when your role allows it.

- **Edit**: the box holds the comment's Markdown. Change it and click **Save**,
  or **Cancel**. **Save** stays off until the text differs.
- **Delete**: the card asks `Delete this comment?`. Click **Delete** to remove
  it in GitLab, or **Cancel**. There is no undo.

If GitLab refuses (`GitLab denied this action for your account.`), the box or
the question stays and shows the message.

### Reactions

The description and every comment show the emoji people reacted with as small
pills, for example `👍 2`. A pill with a coloured border is one you gave;
hover for the names (`alice, bob reacted with :thumbsup:`). Without a GitLab
account the pills are shown but cannot be clicked.

With an account:

- Click a pill to give that emoji, or to take your own back.
- Click the smiley button (`Add reaction`) to open a small grid of eight common
  emoji: `thumbsup`, `thumbsdown`, `smile`, `tada`, `confused`, `heart`,
  `rocket` and `eyes`. Move with the arrow keys, press Enter to choose, and
  Escape (or a click outside) to close the grid. Escape closes only the grid,
  not the drawer.

The buttons are off while the change is sent. If GitLab refuses it, the message
shows next to the pills. GitLab has more emoji than the grid offers; to give
one of them, use it in GitLab, and Insights shows it as a pill like the others.
Reactions are not part of the dashboard data, so Insights does not sync the
project after you react. A system note (for example `added ~bug label`) has no
reactions.

### Suggestions while typing

The comment, reply, edit and description boxes suggest GitLab references after
a trigger character. Press Enter or Tab to insert the highlighted one and
Escape to close the list.

| Type | Suggests | Inserts |
|---|---|---|
| `@` | project members | `@username` |
| `%` | milestones | `%"title"` |
| `~` | labels | `~label` |
| `#` | issues of the same project | `#iid` |
| `!` | open merge requests of the project, most recently updated first, with `Draft:` on drafts | `!iid` |
| `&` | open epics of the project's group | `&iid` |
| `/` at the start of a line | quick actions | `/action` |

A number after `!` also finds the merge request with that number. Epics are a
paid GitLab feature. On GitLab Free, or when the project is in a personal
namespace instead of a group, GitLab refuses the epic list; Insights then shows no
suggestions and does not ask again until you reload the page or connect your
own token.

### Formatting

The comment, reply, edit and description boxes have a toolbar above the text
box, next to the Edit and Preview switch. It edits the Markdown text; there is no
rich-text mode, so what you type is what is sent to GitLab. The buttons are
Text style (Normal text, Heading 1 to 4), Bold, Italic, Strikethrough, Quote,
Code (a fenced block for a selection over several lines), Link, Bulleted, Numbered
and Task list, Table, Quick action (inserts `/` on an empty line, or on a new line
below the current one, and opens the quick action list), and a `+` menu with Horizontal rule, Collapsible section and
Mermaid diagram. A button applies to the selection or the line the caret is on,
and pressing it again on formatted text removes the formatting. The toolbar is
one Tab stop; use Left and Right to move between the buttons. It is disabled
while the preview is shown.

| Keys (Cmd on macOS) | Does |
|---|---|
| Ctrl+B, Ctrl+I | Bold, italic |
| Ctrl+K | Link: `[selection](url)` with `url` selected |
| Ctrl+Shift+X | Strikethrough |
| Ctrl+Shift+7, 8, 9 | Numbered, bulleted, task list |
| Enter in a list or quote | Continues it; on an empty item it ends the list |
| Tab, Shift+Tab in a list | Nests or un-nests the item (elsewhere Tab moves focus) |
| Paste a URL over selected text | `[selection](url)` |

The edits keep the browser's undo, so Ctrl+Z reverts a toolbar action. Ctrl+K
inserts a link here instead of focusing the issue search. Under the box,
**Markdown supported** links to the Markdown help of the GitLab instance, found
from the web address of the issue's author or assignees (GitLab's public
documentation when none has one).

### Older activity

Insights loads the newest 100 comments and system notes. When there are earlier
ones, **Show older activity** appears at the oldest end of the timeline: above
the list with **Oldest first**, below it with **Newest first**. Click it to load
the 100 before the ones shown; repeat until the button is gone. If loading
fails, the message shows beside the button and you can click it again. Label,
milestone and state changes are not loaded this way: Insights reads them once, up
to 300 of each kind, when it opens the issue. If you edit a comment that is
older than the newest 100, the older comments you loaded stay. The edit box then
holds your new text, but the comment keeps showing the old rendering until you
reopen the issue.

## Linked items

1. In the **Linked items** card, click **Add**.
2. Choose the link type: **Relates to**, **Blocks** or **Is blocked by**.
3. Search for the other issue by number (`#12` or `12`) or by words of its
   title. The list shows at most eight issues from the data Insights has, across
   all projects, without the issue itself and issues already linked. Use the
   arrow keys and Enter, or click one. An issue from another project is marked
   with its project id.
4. Click **Add link**.

Each linked item has a **x** button (`Remove link to #12`) that removes the link
in GitLab. Both issues lose it.

**Blocks** and **Is blocked by** are a paid GitLab feature. Insights does not hide
them on GitLab Free: GitLab refuses the link and the form shows why. Some
versions say `Blocked issues not available for current license`; others answer
`link_type does not have a valid value`, which Insights replaces with `Blocks and
Is blocked by links need GitLab Premium or Ultimate.`

## Development and participants

Two read-only parts show what GitLab knows about the issue.

The **Development** card, after Linked items, lists the merge requests that
close the issue (tagged `closes`), the merge requests that only mention it, and
the branches named after it that have no merge request yet. A merge request row
shows its state (Open, Draft, Merged, Closed), `source -> target` branch and the
pipeline status; click the title to open it in GitLab. A branch row opens
GitLab's compare page. As in GitLab, the card is hidden when there is nothing to
show, and also when GitLab cannot provide it (older versions).

The **Participants** row in the sidebar shows the people involved as initials
(hover for the name and `@username`, click for their GitLab profile), at most 12
and then `+N`.

## Child items

A task has no **Child items** card, because GitLab does not allow children
under a task; its Linked items stay.

1. In the **Child items** card, click **Add**.
2. Choose **New task** to create a task under this issue: type a title (up to
   255 characters) and click **Create**. The task is created in the same
   project.
3. Or choose **Existing** to attach a task: search as for links and click
   **Add**. Only tasks of the same project that have no parent yet are listed,
   because GitLab accepts only tasks as children of an issue and a task has one
   parent.

Each child has a **x** button (`Remove #12 from child items`) that detaches it
from this issue. The child issue itself stays.

The child list comes from the synced data, so it updates when Insights has synced
the project, a moment after the change. If GitLab refuses a change, the form
shows GitLab's message. Creating a task
needs a GitLab version recent enough to create work items in a namespace
(GitLab 17 or 18); on an older one GitLab's error is shown.

## Description

1. Click **Edit description**. The box holds the description as Markdown, the
   text you would type in GitLab.
2. Change it. Click **Preview** to see it as GitLab will render it, including
   issue references and task lists. Insights asks GitLab to render it, so the
   preview matches what you will see in GitLab. Click **Edit** to go back.
3. Click **Save**, or **Cancel** to throw the draft away.

### When someone else changed the issue

Insights remembers when the issue last changed in GitLab at the moment you start
editing. When you save, it checks that time again. If it moved and Insights has not
loaded the new state since, nothing is saved and you see:

```text
This issue was changed in GitLab since you opened it. Reload to see the latest version.
```

Your draft stays in the box. Copy it if it is long, then click **Reload**. Insights
loads the issue again and closes the editor. Open the editor again and redo the
edit on top of the new text.

If you add a comment or change a label in Insights while the editor is open, Insights
loads the issue again. As long as the description in GitLab is still the text
you started from, it follows the new time and your save goes through. If the
description itself was changed by someone else, you get the message above. A
change in GitLab that Insights has not loaded yet, even a label added by someone
else, also gives the message.

The check cannot see an edit made in the very moment between the check and the
save. GitLab offers no way to make that part atomic.

## When someone else changes the issue

Insights keeps the open issue up to date. Each time it syncs the project, it
compares the issue's last change in GitLab with the one the drawer loaded. If
the issue is newer and you are not in the middle of anything, the drawer loads
it again quietly: no spinner, and the page keeps its scroll position. The drawer
also checks when you come back to the browser tab after a minute or more.

If you have an editor or form open (an assignee picker, the description, a
reply) or text in the comment box, the drawer does not replace anything. A bar
at the top says `This issue was updated in GitLab.` with a **Reload** button.
**Reload** loads the new state of the issue and leaves your editors and what you
typed in place.

Assignees, milestone, due date, weight and title are checked when you save.
Insights remembers the value each editor started from and asks GitLab for the
current one before it writes. If someone changed that field in the meantime,
nothing is saved and the editor shows:

```text
Changed in GitLab to <value> since you opened this.
```

- **Use theirs** closes the editor and loads what is in GitLab now.
- **Apply mine anyway** saves your value over theirs. Insights checks again against
  the value it just showed you, so a third change in between gives you the
  message again.

Closing or reopening an issue is not checked, because it does nothing harmful
when someone else already did it. Labels are sent as additions and removals, so
they do not overwrite each other. The check cannot see a change made in the
fraction of a second between the check and the save, because GitLab has no
conditional update. A client that calls the Insights API directly can leave out the
`expected_*` fields and gets the old behaviour, the last write wins. The same
happens when you use a Remote profile against an Insights server that is older than
this check: the server ignores what it does not know, so the check is skipped
without a message. Update the server to get it.

## If something goes wrong

| Message | What to do |
|---|---|
| `A personal GitLab access token is required for this action.` | Connect your token in the drawer. |
| `GitLab rejected the access token.` | The token expired or was revoked. Disconnect and connect again. |
| `GitLab denied this action for your account.` | Your role in the project does not allow this change. |
| `Your GitLab token can only read. Creating and changing issues needs a token with the api scope.` | The token has only the `read_api` scope. Create a new token with the `api` scope in GitLab and connect it in the drawer. |
| `Not found in GitLab.` | The issue or project no longer exists, or your token cannot see it. |
| `GitLab request failed.` | GitLab refused the change or could not be reached. Try again, or make the change in GitLab. |
| `This issue was changed in GitLab since you opened it. Reload to see the latest version.` | See [When someone else changed the issue](#when-someone-else-changed-the-issue). |
| `Changed in GitLab to <value> since you opened this.` | See [When someone else changes the issue](#when-someone-else-changes-the-issue). |
| No **Edit assignees**, **Edit milestone**, **Edit due date** or **Edit description** | The server does not support editing (an older server), or the token is missing. See [What you need](#what-you-need). |
| `Editing assignees, milestone and description is unavailable: <reason>` | The server could not read the issue for editing. Read the reason: a rejected token, missing rights, or GitLab not answering. Labels can still be edited. |
