# Tutorial: make Insights fit your labels

For: people who already run Insights against their own GitLab (any variant) and
see a view that does not match their labels. Most issues show `Unset` as
priority and `Backlog` as stage.

At the end you will have: a saved rule set that maps your own labels to issue
types, priorities and workflow stages, and a dashboard whose charts and board
show those values.

Time: about 15 minutes.

You need:

- Insights running with your own GitLab and your own token, and one finished
  sync. If you are not there yet, start with one of the other tutorials:
  [Docker](1-server-docker.md), [VS Code](2-vscode.md) or
  [desktop app](3-desktop.md). To point a server at your GitLab, see
  [Connect the server to GitLab](../how-to/connect-server-to-gitlab.md).
- On a server, or on a Remote profile: the admin password of the server. On a
  Local profile you need no password.

The steps use one example label set. Your labels will differ. Follow the same
steps with your own labels.

| Kind | Labels in the example |
|---|---|
| Issue type | `bug`, `feature` |
| Priority | `P1`, `P2` |
| Workflow stage | `Triage`, `In Progress`, `Review` |

## Words used on this page

- **Label.** A GitLab label on an issue.
- **Rule set.** One YAML file with the rules of one team: how issues get a
  type, a priority and a stage. This tutorial changes one rule set.
- **Row.** One named entry in a list of the editor, for example the type `Bug`.
- **Label matcher.** The part of a row that says which labels belong to it. A
  row can have several matchers. The row `Bug` can match the labels `bug` and
  `defect`.
- **Scoped label.** A GitLab label with `::` in its name, such as `type::bug`.
  The text before `::` is the scope. The whole text is the label.
- **Stage.** One step of your workflow, for example `In Progress`. Stages are
  the columns of the board.
- **First match wins.** Insights checks the rows of a list from top to bottom. An
  issue gets the first row that matches it. Later rows are not checked for
  that list. So the order of the rows matters.

## 1. See the problem

Open the dashboard and look at three things:

- The priority part of the **Open Mix** panel shows mostly `Unset`.
- The **Workflow State** panel shows mostly `Backlog`.
- Below the top bar, a banner says, for example:

  ```text
  7 of your labels aren't used by any rule yet.
  ```

  The number is how many different labels your issues carry that no rule uses.
  With one label it reads `1 of your labels isn't used by any rule yet.`

Write down the numbers you see now. You will compare them in step 6.

Why does this happen? A new rule set starts from the template that ships with
Insights. The template looks for labels such as `type::bug`, `priority::1` and
`workflow::review` (scoped labels, see the words above). Your labels have other names, so nothing matches. Types can
still match in part, because the template also looks for words such as `bug`
and `fix` in the issue title.

The banner shows only when at least one label is unused and Insights can either
suggest a row for one of your labels, or most open issues have no type, no
priority and no stage. The labels `To Do`, `todo`, `Backlog` and `open` are not
counted: an issue without a stage is in `Backlog` already. If you do not see it, you can still follow this
tutorial: in step 2, click **Edit** in the top bar instead of the banner. If
you dismissed the banner earlier, see [Troubleshooting](../how-to/troubleshooting.md#the-set-up-your-view-banner-keeps-showing-or-does-not-show).

## 2. Unlock editing

Click **Set up your view** in the banner. It unlocks editing and then opens the
type suggestions for you. What you do depends on the variant:

| Where you look at Insights | What happens |
|---|---|
| A server, in a browser | A box titled **Unlock Editing** opens. Enter the admin password of the server in **Admin Password** and click **Authenticate**. The server admin sets this password with `ADMIN_PASSWORD`. |
| A Remote profile (VS Code or desktop app) | The same box opens. Enter the admin password of the server. |
| A Local profile (VS Code or desktop app) | No box. Editing opens at once, because the profile belongs to you alone. |

Without the banner, click **Edit** in the top bar. You get the same box or the
same instant unlock. The button then reads **Unlocked**.

When editing is unlocked, a bar appears with the label **Edit mode**. On its
right you find **Save & apply** and **Lock**. Nothing you change is saved until
you click **Save & apply**.

## 3. Accept the type suggestions

A window titled **Open Mix Rules** opens on the **Types** tab. The banner opens
the part with the most suggestions. In the example, types, priorities and
stages have two suggestions each, and types come first. The window shows a list
of suggestions and a text that says:

> We recognised these by their name, such as type::… or common words. Tick the
> ones you want; nothing is saved until you choose Save & apply.

Each line shows a row name, the label it comes from, and how many issues carry
the label. In the example:

```text
Bug ← bug · 14 issues · added to the existing row
Feature ← feature · 10 issues · added to the existing row
```

Insights recognises plain labels from a list of common words. For types the words
are, among others, `bug`, `defect`, `feature`, `enhancement`, `story`, `task`,
`chore` and `epic`. The full list is in [Label
suggestions](../reference/label-suggestions.md). The template already has rows
named `Bug` and `Feature`, so each line ends with `added to the existing row`.
Insights only adds your label to the row. If a row of that name did not exist,
Insights would make a new one.

All lines are ticked. Untick what you do not want. Click **Add selected**.

Now the **Bug** row shows a chip `bug` and the **Feature** row shows a chip
`feature`. A chip is one label matcher. Insights matches the label text exactly,
including upper and lower case. The label `Bug` is not the same as `bug`.

Next to each row you may see a small count such as `3→14`. It means: before your
change 3 issues had this type, after your change 14 have it. The count includes
closed issues. It can take a second to appear.

If an issue has both `bug` and `feature`, it gets the row that is higher in the
list, because the first match wins. Use the arrow buttons of a row to change
the order.

A row matches an issue by its labels or by words in its title. The template rows
have title words too. They are whole words, and upper and lower case do not
matter. `Bug` has the words bug, fix, error and crash, `Feature` has feature and
enhancement, and `Task` has task and refactor. So `Fix login` and `FIX login`
match `Bug`, but `Padding in prefix` matches nothing. An issue with the label
`feature` and the title `Fix login` stays `Bug`, because `Bug` is higher and its
title word `fix` matches. To avoid this, remove the title words you do not want.
They are listed under **Title words** below the labels of each row. Remove a word
with the **x** on its chip. The exact patterns are in the [Rules YAML
reference](../reference/rules-yaml.md#what-the-shipped-template-sets).

## 4. Set the priorities

In the same window, click **Priority** at the top (next to **Types**). Click
**Suggest (2)**. The list shows:

```text
P1 ← P1 · 6 issues · added to the existing row
P2 ← P2 · 9 issues · added to the existing row
```

Insights reads `P1` to `P4`, `prio 1`, `priority 2` and similar names as
priorities. The template already has the rows `P1`, `P2` and `P3`, so the lines
end with `added to the existing row`. Click **Add selected**.

The order of the priority rows is also the ranking order on the dashboard. The
top row is the most urgent. Check that `P1` is above `P2`.

Below the list a line may read `Unset: 40→25 (−15)`. These are issues with no
priority. The line shows how many there are before and after your change.

## 5. Set the stages

Close the window with its **X** button. Now open the stages:

- With the charts visible, click **Edit** on the **Workflow State** panel.
- With the charts hidden, click **Stages** in the edit bar.
- In the board view, click **Stages** above the board.

A window titled **Workflow Stages** opens. Its subtitle says: `Board columns in
order. Unmatched open issues land in Backlog.`

1. Click **Suggest (2)**. The list shows `In Progress ← In Progress` with the
   note `active stage`, and `Review ← Review` with the notes `waiting stage` and
   `added to the existing row`.
2. Do not click **Add selected** yet. Look below the list, at **Other labels on
   your issues not used by any rule.** It shows `Triage`, because Insights has no
   suggestion for it. Open the list **Add to…** next to `Triage` and choose
   **New row**. A stage named `Triage` appears.

   If your issues also have a label such as `To Do`, you do not add it. A line
   says `Backlog is automatic: To Do needs no stage.` An issue without a stage is
   in `Backlog`, which is the right place for work that has not started.

   Do this before **Add selected**. The suggestion panel, with the list of other
   labels, closes after **Add selected**, and the **Suggest** button goes away
   when nothing is left to suggest.
3. Click **Add selected**.
4. Set the kind of each stage with the three buttons **Active**, **Waiting**
   and **Done**:
   - `Triage`: **Waiting**. The work waits for someone to look at it.
   - `In Progress`: **Active**. Someone works on it now.
   - `Review`: **Waiting**.
5. If your rule set started from the template, it also has the stages
   `Architecture`, `Implementation`, `Testing` and `Done`. You do not use them.
   Click the bin icon of each to remove them. Closed issues always show as
   `Done`, so you do not need a `Done` stage of your own.
6. Use the arrow buttons so that the order is `Triage`, `In Progress`, `Review`.
   The stages are the board columns, in this order. The board shows a column
   only when it has issues.

Issues with none of these labels stay in `Backlog`. You do not add `Backlog`
yourself. Insights adds it for you.

## 6. Check the effect before you save

Look at the counts next to the rows, such as `0→12` for `In Progress`. This is
the preview of what **Save & apply** would do. Nothing has changed yet.

The status line in the edit bar reads `Unsaved changes`. If it reads
`2 problems` instead, a row is incomplete, for example a row with no name.
**Save & apply** stays grey until you fix it. The problem text appears under the
row. To undo everything since the last save, click **Discard**.

## 7. Save and apply

Click **Save & apply**. The status reads `Saving & recalculating…`, and then a
notice says:

```text
Saved. The dashboard has been recalculated.
```

On the first save, Insights copies the template into your own rules folder and
applies your change there. Where that folder is depends on the variant. See
[Data locations](../reference/data-locations.md). Insights also keeps the version
before the save. You find it later under **More**, then **Earlier versions**.

## 8. Confirm the charts changed

Close the window and look at the dashboard again:

- The priority part of **Open Mix** shows `P1` and `P2` slices, and a smaller
  `Unset` slice.
- **Workflow State** shows `Triage`, `In Progress` and `Review`, and `Backlog`
  has fewer issues.
- Switch to the board view. The columns are your stages that have issues.

Click **Lock** in the edit bar to leave edit mode. The banner never shows while
editing is unlocked. Look at the top of the page after you lock: in the example
every label is now used by a rule, so the banner is gone.

If the banner is still there, or the numbers do not move, see
[Troubleshooting](../how-to/troubleshooting.md).

## What next

- Add more mappings, such as impact: [Map labels to types, priorities and
  impact](../how-to/map-labels-to-types-priorities-impact.md).
- Match issues by title words or with patterns: [Match titles and use
  regex](../how-to/match-titles-and-regex.md).
- Different rules for different teams: [Set up rules per
  team](../how-to/set-up-rules-per-team.md).
- Understand what the rules do: [How rules shape the
  view](../explanation/how-rules-shape-the-view.md).
- Look up every key: [Rules YAML reference](../reference/rules-yaml.md).
