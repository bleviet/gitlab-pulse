# How to map labels to types, priorities and impact

For: people who run Insights and want issue types, priorities or impact levels to
follow their own GitLab labels.

This solves: adding, changing and ordering the rows for types, priorities and
impact, and saying which labels belong to each row.

Words used here. A **row** is one named entry, such as the type `Bug`. A **label
matcher** is one entry in a row that says which labels belong to it. **First
match wins** means Insights checks the rows from top to bottom and an issue gets
the first row that matches. If you have not done this before, the
[tutorial](../tutorials/4-make-insights-fit-your-labels.md) walks through it once.

## Before you start

Unlock editing. Click **Edit** in the top bar.

- On a server, or on a Remote profile, enter the admin password of the server
  and click **Authenticate**.
- On a Local profile in VS Code or the desktop app, there is no login.

If the instance has more than one rule set, choose the one you want to change
in the rule-set dropdown of the edit bar. See [Set up rules per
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
| `Regex pattern …` | A regex, which is a short pattern that describes text. It appears when you type `regex:` or put the text between slashes, such as `/^P[12]$/`. See [Match titles and use regex](match-titles-and-regex.md). |
| `Use "x" as label` | The text `x` as an exact label, even when no issue has it yet. |

A chip is one label matcher. Click the small **x** on a chip to remove it. If you
point at a chip and see `No issue matches this right now`, the matcher matches
no issue at the moment.

Matching is exact and case sensitive. The label `Bug` does not match the matcher
`bug`.

## Let Insights suggest rows

Click **Suggest (n)** next to **Add type**, **Add priority** or **Add impact**.
Insights looks at the labels no rule uses and proposes rows for the ones it
recognises. Tick the ones you want and click **Add selected**.

Insights recognises scoped labels such as `type::incident` or `priority::2`, and
plain words such as `bug`, `P1` or `blocker`. A **scoped label** is a GitLab
label with `::` in its name. The full lists are in [Label
suggestions](../reference/label-suggestions.md).

A suggested row gets the label as an exact matcher. If a row with the same name
exists, the label is added to it. The line then says `added to the existing
row`.

Suggestions and their counts use only the issues that this rule set governs: the
issues of its own projects, or for the default rule set, the projects no other
rule set lists. The same holds for the list of other labels below.

The **Suggest** button shows only when the list is empty or when Insights still has
something to suggest. For a label Insights does not recognise, use the label field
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
- A row matches an issue by its labels **or** by words in its title, and the
  first row that matches wins. The template rows have title words too. They are
  whole words, and upper and lower case do not matter. `Bug` has bug, fix, error
  and crash. `Feature` has feature and enhancement. `Task` has task and refactor.
  `Fix login` and `FIX login` match `Bug`, but `Padding in prefix` matches
  nothing. So an issue with the label `feature` and the title `Fix login` stays
  `Bug` when `Bug` is higher in the list. Remove the title words you do not want.
  The exact patterns are in the [Rules YAML
  reference](../reference/rules-yaml.md#what-the-shipped-template-sets). See also
  [Match titles and use regex](match-titles-and-regex.md).
- The YAML key for impact is `classification.impact`. An older key
  `severity` is read as impact if the file has no `impact`. See the [Rules YAML
  reference](../reference/rules-yaml.md#classification).
- The colour of a row comes from the rule colours. See [Change
  colours](change-colours.md).

## Related pages

- [How rules shape the view](../explanation/how-rules-shape-the-view.md)
- [Troubleshooting](troubleshooting.md#a-label-is-not-matched)
