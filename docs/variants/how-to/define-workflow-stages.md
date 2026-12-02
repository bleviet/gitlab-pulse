# How to define workflow stages

For: people who run Insights and want the board and the Workflow State chart to
follow their own GitLab labels.

This solves: adding stages, giving each one a kind, and putting them in order.

A **stage** is one step of your workflow, such as `In Progress`. Stages are the
columns of the board. A stage has a name, a kind, and label matchers. A **label
matcher** says which labels put an issue in the stage. **First match wins**
means Insights checks the stages from top to bottom, and an issue lands in the
first stage that matches it.

Unlock editing first. Click **Edit** in the top bar. A server and a Remote
profile ask for the admin password. A Local profile in VS Code or the desktop
app does not. See the [tutorial](../tutorials/4-make-insights-fit-your-labels.md#2-unlock-editing)
for the steps.

## Open the stage editor

Use any of these. All open the window **Workflow Stages**:

- Click **Edit** on the **Workflow State** panel.
- With the charts hidden, click **Stages** in the edit bar.
- In the board view, click **Stages** above the board.

## Add a stage

1. Click **Add stage**.
2. Type the name in **Stage name**. Names must be unique in the rule set.
3. Choose the kind with the buttons **Active**, **Waiting** or **Done**. See
   [the three kinds](#the-three-kinds) below.
4. Click the label field and add the labels that put an issue in this stage. See
   [Map labels to types, priorities and
   impact](map-labels-to-types-priorities-impact.md#add-a-row) for how the label
   field works.
5. Optional: click **+ Description** and write a short note about the stage.

You can also click **Suggest (n)** to let Insights propose stages from your labels.
Insights recognises scoped labels with the scope `workflow`, `status`, `stage` or
`state`, and a list of plain words. A **scoped label** is a GitLab label with
`::` in its name, such as `status::in-progress`. The full lists are in [Label
suggestions](../reference/label-suggestions.md). Labels it does not recognise,
such as `Triage`, appear under **Other labels on your issues not used by any
rule**. Use **Add to…** and **New row** there. This list is only available while
the suggestion panel is open, so use it before you click **Add selected**. A
stage added from that list starts as **Active**.

The suggestions and the counts use only the issues that this rule set governs, so
the list does not show labels of projects that another rule set handles.

Labels that only mean "not started" need no stage: `To Do`, `todo`, `to-do`,
`Backlog` and `open`. Insights does not suggest them and does not list them as other
labels. If your issues carry them, the panel says `Backlog is automatic: To Do
needs no stage.` with the names of your labels, so you know why they are missing. An open issue without a stage is in
`Backlog` already.

## The three kinds

| Button | Value in YAML | Use it for |
|---|---|---|
| **Active** | `active` | Work that someone is doing now. |
| **Waiting** | `waiting` | Work that waits, for example for review or a test. |
| **Done** | `completed` | Work that is finished. |

The kind is stored with every issue. Each kind has its own colour setting. See
[Change colours](change-colours.md). A stage in a YAML file without a `type`
is `waiting`. A stage you add in the editor starts as `active`.

## Put the stages in order

Use the arrow buttons of a stage. The order is the order of the columns on the
board and in the Workflow State chart. It is also the order of the check: an
issue that has the labels of two stages lands in the one that is higher in the
list.

## What Insights adds by itself

- **Backlog.** An open issue that matches no stage lands in `Backlog`. You do
  not define it. It comes first, when it has issues.
- **Done.** When the rule set has at least one stage, every closed issue is
  shown as `Done`, whatever its labels. It comes last, when it has issues. You do
  not need a stage for it. A stage that you call `Done` only catches open
  issues with its labels.
- With no stages at all, every issue shows as `Backlog`, closed ones too.
- The board and the Workflow State chart show a column only for a stage that
  has issues in the current view.

## Remove or change a stage

Click the bin icon to remove a stage. Edit the name or the labels in place. The
count next to a stage, such as `0→12`, shows the issues before and after your
unsaved change. It includes closed issues.

## Set the stale limit

The days after which an open issue counts as stale are set in the quality
editor. See [Set the stale limit and quality
checks](set-quality-checks.md). The days on a board card are the days since the
issue was last updated. They are not the days since it entered the stage.

## Save

Click **Save & apply**. If the edit bar says `N problems`, read the text under
the stage first. Typical messages:

- `Give this stage a name.`
- `"In Progress" is already used. Stage names must be unique.`
- `Enter a value to match.` (an empty label matcher)

## Related pages

- [Tutorial: make Insights fit your labels](../tutorials/4-make-insights-fit-your-labels.md)
- [Rules YAML reference](../reference/rules-yaml.md#workflow)
- [How rules shape the view](../explanation/how-rules-shape-the-view.md#stages-closed-issues-and-stale-issues)
