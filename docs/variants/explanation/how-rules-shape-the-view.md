# How rules shape the view

For: anyone who wants to understand why the dashboard shows the numbers it
shows, and why a change in the rules changes them.

This page explains the reasoning. It gives few steps. For steps, start with the
[tutorial](../tutorials/4-make-insights-fit-your-labels.md). For every key, see the
[Rules YAML reference](../reference/rules-yaml.md).

## Words used on this page

- **Rule set.** One YAML file with the rules of one team.
- **Row.** One named entry in a list of a rule set, such as the type `Bug`.
- **Label matcher.** An entry in a row that says which labels belong to it.
- **Stage.** One step of the workflow. Stages are the board columns.
- **Context.** A group of issues, such as a product area, used by the Context
  filter.
- **First match wins.** Insights checks the rows of a list from top to bottom. The
  issue gets the first row that matches. The other rows are not used for that
  list.

## From labels to charts

GitLab itself has no idea what a "bug" or "priority 1" is. It only has labels
(some of them scoped labels, which have `::` in their name, such as `type::bug`)
and a title. Insights needs the meaning, and you give it with rules. The path is:

1. **Sync** copies the issues from GitLab into Insights, with their labels and
   titles. It knows nothing about your rules. See [How sync
   works](how-sync-works.md).
2. **Classification** gives each issue a type, an impact and a priority. For
   each of the three lists, Insights looks for the first row whose labels or title
   words match the issue.
3. **Stage** puts each issue in a workflow stage, from its labels.
4. **Contexts** add the groups the issue belongs to.
5. **Checks** compute whether the issue is stale, how old it is and how long it
   took to close, and flag issues that break your quality rules, such as a missing
   required label or a cycle time over the limit.
6. **Charts, board and table** show these values. A chart never reads a label
   itself. It reads the values from steps 2 to 5.

Insights does not store the result of steps 2 to 5. It calculates them from the
stored issues and the current rules each time it builds the dashboard. That has
two effects. A change in the rules applies to all issues, old and new, at once,
and you do not need a new sync. Besides the issues and the rules, the only other
input is the time: age, stale flags and days in stage depend on the current
date. So two instances with the same issues and the same rules show the same
numbers at the same moment, and the numbers move a little as days pass.

## First match wins, and why order matters

Take the type list:

```text
1. Bug      labels: bug
2. Feature  labels: feature
```

An issue with the labels `bug` and `feature` gets `Bug`, because `Bug` is higher.
The order of the labels on the issue does not matter. Only the order of the rows
matters. If you swap the rows, the same issue becomes a `Feature`.

The benefit of "first match wins" is that every issue has at most one value in a
list, so a chart counts each issue once. A donut chart of types adds up to the
number of issues only if each issue has one type. If an issue could have two
types, the slices would add up to more than the issues.

For the priority list, the order has a second meaning. The row at the top is
the most urgent. Insights uses that rank, for example, to find the top priority
group in the VS Code sidebar, and to colour a priority that has no colour of its
own.

Stages use the same rule. An issue with the labels of two stages lands in the
higher one.

Contexts are the exception. They answer a different question: "which areas does
this concern?" An issue can concern two areas, so it can have several contexts,
and the order does not matter.

## Why labels are matched exactly

A plain label matcher means "equal to". `bug` does not match `Bug` or `bugfix`.
Exact, case-sensitive matching is the default. A rule that matches too much is
hard to see, because a wrong match changes a number without any message. With
exact matching, the usual failure is one you can see: a label that no row uses.
Insights can count those labels and show them in the **Set up your view** banner.

When you want more, you say so in the matcher. `contains:` matches part of a
text, and `regex:` matches a regex. A **regex** (regular expression) is a short
pattern that describes text, such as `^iteration-\d+$`. Both are case sensitive too. For a match
that ignores case you write a regex with the flag `(?i)`.

Title words follow the same rules. A title matcher with no prefix must equal the
whole title, so the editor always writes `contains:` for title words. A
`contains:` word also matches inside longer words, and that is a quiet source of
wrong matches: `contains:fix` finds `prefix`. The shipped template therefore
writes its title words as regexes that match a whole word and ignore case, and it
leaves out common verbs such as `add` or `update` that appear in titles of every
type.

## Unset

When no row of a list matches an issue, the issue has no value in that list. The
dashboard shows `Unset`. That is not an error. It means "no rule knows this
issue". A view in which most issues are `Unset` almost always means that the
labels in GitLab and the labels in the rules do not meet. This is the case the
banner `N of your labels aren't used by any rule yet.` is for.

The banner counts the different labels that no rule uses. It does not count `To
Do`, `todo`, `Backlog` and `open`, because an issue without a stage is in
`Backlog` already. It appears when at
least one label is unused and either Insights can suggest a row for one of the
unused labels, or more than half of the open issues have no type, no priority
and no stage. The second test catches the case where your labels are unusual
and Insights cannot guess a name, but the view is clearly empty. The banner is a
nudge. You can dismiss it. It comes back after any change to a rule file, if the
conditions still hold. It never shows in the demo build.

## Stages, closed issues and stale issues

**Stages.** GitLab knows only two states: opened and closed. Teams have more
steps, and they put them in labels, such as `In Progress` or `Review`. Stages
turn those labels into steps. The order of the stages is the order of the board
columns.

Insights adds two things you do not define.

- An open issue that matches no stage is in `Backlog`. "No stage label" counts as
  "not started". A missing label never hides an issue. It shows up in the first
  column.
- A closed issue is `Done`, whatever labels it still carries. Labels often stay
  on closed issues. If labels decided, a closed issue with the label `In
  Progress` would stay in that column. The state in GitLab decides instead. This
  happens when the rule set has at least one stage. With no stages, there is
  nothing to put issues in, and everything is `Backlog`.

Each stage has a kind: **active**, **waiting** or **completed** (**Done** on the
button). The kind says what the step means, apart from its name. Two teams can
name their steps differently, and Insights can still tell which steps are work in
progress and which are queues. The kind is stored with every issue and has its
own colour setting.

**Stale issues.** An open issue is stale when nobody has changed it for more
than the stale limit, 30 days unless you set another. Insights uses the date that
GitLab gives as "last updated". It is a simple sign that work stopped. The days
on a board card use the same date, so they count the days since the last update,
not since the issue entered the stage.

## One rule set per project

A rule set may name the projects it applies to. A project uses one rule set, and
one rule set, the default, covers every project that no other rule set names.

What if several rule sets could apply to one project and Insights merged them? The
answer to "why is this issue `Unset`?" would then need several files and a merge
order. With one rule set per project, you open one file and read it from top to
bottom. Insights prevents conflicts. It refuses to save a rule set that names a
project that another one has, and it refuses a second default. A file that you
edit on disk can still break these rules. Insights then uses the file that comes
first by name, and the edit bar lists the other file with the reason, so a rule
set that does nothing does not stay hidden.

The team name belongs to the rule set. It is stored on each issue and feeds the
team filter. Two rule sets with the same team name look like one team in the
filter, which can hide a mistake, so the editor warns you.

Colours are the exception to "one rule set per project". Only the default rule
set sets them, so the same value has the same colour for every team.

## Why rules belong to an instance

Each Insights server and each Local profile has its own rule sets. A Remote profile
shows the rules of its server. Rules are not shared between instances. If they
were, Insights would have to merge two edited versions and decide which one wins,
and the numbers on a screen could change because of an edit on another machine.
With separate rules, every number comes from one rule set in one place.

You can still copy a rule set by export and import. See [Share rules between
instances](../how-to/share-rules.md) and [Instances and
data](instances-and-data.md).

## Why a change is a draft first

When you edit rules in the app, nothing is saved until you click **Save &
apply**. Insights shows the effect beside each row as `before→after`, computed on
your real issues. A rule change moves numbers on a dashboard that others may
read. A draft with a preview lets you see "this moves 12 issues from `Unset` to
`P1`" before anyone else does. Every save keeps the previous file under
**Earlier versions**, so a bad change can be undone.

## Related pages

- [Tutorial: make Insights fit your labels](../tutorials/4-make-insights-fit-your-labels.md)
- [Rules YAML reference](../reference/rules-yaml.md)
- [Instances and data](instances-and-data.md)
