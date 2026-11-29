# How to set the stale limit and quality checks

For: people who run Pulse and want to change when an issue counts as stale, or
which labels and fields an issue of a type must have.

This solves: setting the number of days after which an open issue is stale, the
cycle time limit, and the required labels and fields per issue type.

An open issue is **stale** when nobody has updated it for more than a number of
days. The default is 30 days. A **required label** or **required field** is
something that every open issue of one type must have.

Unlock editing first. Click **Edit** in the top bar. A server and a Remote
profile ask for the admin password. A Local profile in VS Code or the desktop
app does not. See the [tutorial](../tutorials/4-make-pulse-fit-your-labels.md#2-unlock-editing).

## Open the quality editor

- With the charts visible, click **Edit** on the **Issue Quality Signals**
  panel.
- With the charts hidden, click **Quality** in the edit bar.

The window is titled **Quality Signals**.

## Set the stale limit

1. Change the number in **Stale after … days quiet**. Use a whole number of 1 or
   more. A smaller number means more issues are stale.
2. Look at the count next to it, such as `5→12`. It shows the stale issues
   before and after your unsaved change.
3. Click **Save & apply**.

A stale issue is marked on its board card, in the table and in the issue drawer.
In VS Code, the sidebar group `Stale Issues` lists them. Pulse counts the days
since the issue was last updated. The YAML key is
`validation.stale_threshold_days`.

## Cycle time

The field **Cycle time > … days** sets `validation.max_cycle_time_days`. It is
accepted and saved, but it flags no issue at the moment: the check looks at open
issues only, and an open issue has no cycle time.

## Required fields and labels per type

Below the two numbers, the window has one block for each issue type of the rule
set. If it says `Add an issue type first to set per-type requirements.`, add a
type first. See [Map labels to types, priorities and
impact](map-labels-to-types-priorities-impact.md).

1. Click the field buttons that every open issue of this type must have:
   **Assignee**, **Milestone**, **Description**, **Impact**, **Priority**. A
   button that is on means the field is required.
2. Under them, add label matchers for labels that every open issue of this type
   must have. The field works like the label field of a row. See [Match titles
   and use regex](match-titles-and-regex.md) for the matcher forms.
3. Click **Save & apply**.

Pulse flags an open issue that lacks a required field or label with
`MISSING_FIELD` or `MISSING_LABEL`. These findings show in only two places: the
import preview, under `Issues flagged`, and the effect preview of this editor.
They do not show on cards, in the table or in the drawer.

If a rule set has required labels or fields but no `type` category, a project
with open issues disappears from the dashboard with no message. Keep a `type`
category in the rule set. See the [Rules YAML
reference](../reference/rules-yaml.md#validation).

## Related pages

- [Define workflow stages](define-workflow-stages.md)
- [How rules shape the view](../explanation/how-rules-shape-the-view.md#stages-closed-issues-and-stale-issues)
