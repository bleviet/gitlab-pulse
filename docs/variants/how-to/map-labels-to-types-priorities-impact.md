# How to map labels to types, priorities and impact

For: people who run Pulse and want issue types, priorities or impact levels to
follow their own GitLab labels.

This solves: adding, changing and ordering the rows for types, priorities and
impact, and saying which labels belong to each row.

Words used here. A **row** is one named entry, such as the type `Bug`. A **label
matcher** is one entry in a row that says which labels belong to it. **First
match wins** means Pulse checks the rows from top to bottom and an issue gets
the first row that matches. If you have not done this before, the
[tutorial](../tutorials/4-make-pulse-fit-your-labels.md) walks through it once.

## Before you start

Unlock editing. Click **Edit** in the top bar.

- On a server, or on a Remote profile, enter the admin password of the server
  and click **Authenticate**.
- On a Local profile in VS Code or the desktop app, there is no login.

If the instance has more than one rule set, choose the one you want to change
in the **Rule set** list of the edit bar. See [Set up rules per
team](set-up-rules-per-team.md).

## Open the editor

- Types and priorities: click **Edit** on the **Open Mix** panel. If the charts
  are hidden, click **Types & Priority** in the edit bar. Choose **Types** or
  **Priority** at the top of the window **Open Mix Rules**.
- Impact: click **Impact** in the edit bar. The window is titled **Impact**.

## Add a row

1. Click **Add type**, **Add priority** or **Add impact**.
2. Type the row name in the name field, for example `Bug` or `P1`. The name is
   what the dashboard shows. It must be unique in its list.
3. Click the label field, which says `Add label (or /regex/)…`. A list opens
   with the labels of your issues and the number of issues that carry each one.
   Type to narrow the list. Press **Enter** or click to add a label.
4. Add more labels if the row has several, for example `bug` and `defect`.

Besides your labels, the list can offer other choices:

| Choice | What it adds |
|---|---|
| A label from your issues | The label, matched exactly. |
| `Label containing "x" (N)` | Every label that contains the text `x`. `N` is how many labels match now. |
| `Regex pattern …` | A pattern. It appears when you type `regex:` or put the text between slashes, such as `/^P[12]$/`. See [Match titles and use regex](match-titles-and-regex.md). |
| `Use "x" as label` | The text `x` as an exact label, even when no issue has it yet. |

A chip is one label matcher. Click the small **x** on a chip to remove it. If you
point at a chip and see `No issue matches this right now`, the matcher matches
no issue at the moment.

Matching is exact and case sensitive. The label `Bug` does not match the matcher
`bug`.

## Let Pulse suggest rows

Click **Suggest (n)** next to **Add type**, **Add priority** or **Add impact**.
Pulse looks at the labels no rule uses and proposes rows for the ones it
recognises. Tick the ones you want and click **Add selected**.

What Pulse recognises:

- Scoped labels whose scope fits the list. For types the scope is `type` or
  `kind`, for impact `impact`, `severity` or `sev`, for priority `priority` or
  `prio`. The label `type::incident` becomes the row `Incident`. The label
  `priority::2` becomes the row `P2`.
- Plain words. For types: `bug`, `defect`, `fault`, `feature`, `enhancement`,
  `story`, `user story`, `task`, `chore`, `maintenance`, `epic`, `incident`.
  For priority: `P1` to `P4` (also `prio 1`, `priority 2`), `urgent` and
  `critical` as `P1`, `high priority` as `P2`, `medium priority` as `P3`,
  `low priority` as `P4`. For impact: the plain words `blocker`, `major`,
  `minor` and `trivial`. The words `critical`, `high`, `medium`, `low` and
  `normal` count as impact only with a prefix, such as `severity high` or
  `impact critical`, because alone they could also mean a priority. A number
  works too: `severity 2` is `High`.
  Dashes, underscores, colons and spaces in the label count as the same thing,
  and upper and lower case do not matter for recognising a word.

A suggested row gets the label as an exact matcher. If a row with the same name
exists, the label is added to it. The line then says `added to the existing
row`.

The **Suggest** button shows only when the list is empty or when Pulse still has
something to suggest. For a label Pulse does not recognise, use the label field
of the row.

At the bottom of an open suggestion panel, **Other labels on your issues not
used by any rule** lists the rest. Use **Add to…** next to a label to put it in
**New row** (a new row named like the label) or in one of your rows. Do this
before you click **Add selected**, because the panel closes after that.

## Put the rows in order

Use the arrow buttons of a row to move it up or down.

- **Types and impact:** the first row that matches wins. Put specific rows above
  general ones.
- **Priority:** the first row that matches wins, and the order is also the rank.
  The top row is the most urgent. The VS Code sidebar group `Priority 1 /
  Urgent` lists issues of the top row. A priority with no colour of its own gets
  its colour from its rank. See [Change colours](change-colours.md).

The order of rows decides, not the order of an issue's labels. If an issue has
both `P2` and `P1`, it gets whichever row is higher in the list.

## Remove a row

Click the bin icon of the row. Template rows that you do not use can go.
Issues that matched the row are then `Unset` for that list, unless another row
matches them.

## Check and save

1. Look at the counts next to the rows, such as `3→14`. The first number is how
   many issues had the value before, the second how many have it after your
   change. The line `Unset: 40→25 (−15)` under the list counts issues with no
   value. The counts include closed issues.
2. If the edit bar says `N problems`, fix them first. The text is under the row.
3. Click **Save & apply**. The notice `Saved. The dashboard has been
   recalculated.` confirms it.

## Good to know

- An issue gets a value from each list on its own. It can be `Bug`, `P1` and
  `High` at the same time.
- An issue that matches no row is `Unset` in that list.
- Types can also match words in the issue title. See [Match titles and use
  regex](match-titles-and-regex.md).
- The YAML key for impact is `classification.impact`. An older key
  `severity` is read as impact if the file has no `impact`. See the [Rules YAML
  reference](../reference/rules-yaml.md#classification).
- The colour of a row comes from the rule colours. See [Change
  colours](change-colours.md).

## Related pages

- [How rules shape the view](../explanation/how-rules-shape-the-view.md)
- [Troubleshooting](troubleshooting.md#a-label-is-not-matched)
