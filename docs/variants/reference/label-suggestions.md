# Label suggestions

For: people who want to know which of their labels the **Suggest** button
recognises, and what row it proposes.

This page lists the scopes and words that Insights knows for types, impact,
priorities and stages. For the steps, see [Map labels to types, priorities and
impact](../how-to/map-labels-to-types-priorities-impact.md) and [Define workflow
stages](../how-to/define-workflow-stages.md).

A **scoped label** is a GitLab label with `::` in its name, such as
`type::bug`. The text before `::` is the scope. The whole text is the label.

## How a label is read

Insights looks at each label on your issues that no rule uses yet. It does not
suggest a label when a row already covers it with an exact or `contains:`
matcher.

Only issues that the edited rule set governs are looked at: the issues of the
projects in its `project_ids`, or for the default rule set, the issues of the
projects that no other rule set lists. The counts in the suggestion lines
(`· 14 issues`) and the list **Other labels on your issues not used by any rule**
use the same issues. While you change **Projects** in the editor, the lists follow
your unsaved choice.

1. **A scoped label** (`scope::value`). If the scope belongs to the list, the
   value becomes the row name. Other scoped labels are not suggested.
2. **A plain label** (no `::`). Insights changes the label to lower case, treats
   `-`, `_`, `:` and spaces as the same thing, and looks the result up in the
   word lists below.

The row name from a scoped label is made from the value: `-` and `_` become
spaces, and each word gets a capital letter. `type::user-story` gives `User
Story`. For priorities, a number becomes `P` and the number: `priority::2` gives
`P2`. Backlog words are never suggested as a stage. See [Backlog words](#backlog-words).

If a row with the same name exists (upper and lower case do not matter), the
label is added to that row, and the suggestion line ends with `added to the
existing row`. Otherwise Insights makes a new row at the end of the list. The label
is stored as an exact matcher.

## Scopes per list

| List | Scopes |
|---|---|
| Types | `type`, `kind` |
| Impact | `impact`, `severity`, `sev` |
| Priority | `priority`, `prio` |
| Stages | `workflow`, `status`, `stage`, `state` |

Scopes are compared in lower case.

## Plain words for types

| Label | Row |
|---|---|
| `bug`, `defect`, `fault` | `Bug` |
| `feature`, `enhancement`, `story`, `user story` | `Feature` |
| `task`, `chore`, `maintenance` | `Task` |
| `epic` | `Epic` |
| `incident` | `Incident` |

## Plain words for priorities

| Label | Row |
|---|---|
| `P1`, `P2`, `P3`, `P4`; also `prio 1`, `priority 2` | `P1` to `P4` |
| `urgent`, `critical` | `P1` |
| `high priority` | `P2` |
| `medium priority` | `P3` |
| `low priority` | `P4` |

## Plain words for impact

| Label | Row |
|---|---|
| `blocker` | `Critical` |
| `major` | `High` |
| `minor`, `trivial` | `Low` |
| `severity` or `sev` or `impact`, followed by `critical`, `blocker`, `high`, `major`, `medium`, `normal`, `low`, `minor` or `trivial`, such as `severity high` | `Critical`, `High`, `Medium` or `Low` |
| `severity`, `sev` or `impact`, followed by `1`, `2`, `3` or `4` | `Critical`, `High`, `Medium`, `Low` |

The words `critical`, `high`, `medium`, `low` and `normal` alone are not
suggested as impact. Alone they could also be priorities.

## Plain words for stages

| Label | Row | Kind |
|---|---|---|
| `doing`, `in progress`, `wip` | `In Progress` | active |
| `implementation`, `development` | `Implementation` | active |
| `review`, `code review`, `in review` | `Review` | waiting |
| `qa`, `testing`, `test`, `verification` | `Testing` | waiting |
| `blocked` | `Blocked` | waiting |
| `on hold` | `On Hold` | waiting |
| `waiting` | `Waiting` | waiting |
| `done`, `closed`, `resolved` | `Done` | done |
| `released` | `Released` | done |

A label that is not on this list, such as `Triage`, appears under **Other
labels on your issues not used by any rule**. Add it with **Add to…**.

In the suggestion lines, the kind is written as the buttons of the stage editor
read: `active stage`, `waiting stage` and `done stage`. The value in the YAML file
for the last one is `completed`.

For a scoped stage label, Insights takes the kind from the value. The words `done`,
`closed`, `released`, `complete` and `completed` give a done stage. The words
`review`, `test`, `testing`, `qa`, `verify`, `validation`, `blocked`, `waiting`
and `ready` give a waiting stage. Every other value gives an active stage.

### Backlog words

A label that only says "not started" needs no stage, because an open issue that
matches no stage is in `Backlog` already. These labels are never suggested, and
they are not counted as unused labels. They are also not listed under **Other
labels on your issues not used by any rule**, and the **Set up your view** banner
does not count them. The words are `To Do`, `todo`, `to-do`, `to_do`, `Backlog`
and `open`, in any case of letters. A scoped label counts when its scope is one of
the stage scopes and its value is one of these words, such as `status::todo` or
`workflow::backlog`. `type::open` is not a backlog word, because `type` is not a
stage scope.

When the stage editor has such labels on its issues, the suggestion panel shows a
note, for example `Backlog is automatic: To Do, todo need no stage.` The note
lists only labels that no stage of the rule set already matches, and only in the
stage editor.

## Order of the suggestions

Suggestions are listed by a fixed order that follows a typical workflow. Impact
goes from critical to low. Priorities go `P1`, `P2`, and so on. Stages go from
backlog-like words, through design, doing, review and test, to done. Types are
sorted by name.

## Related pages

- [Rules YAML reference](rules-yaml.md)
- [Match titles and use regex](../how-to/match-titles-and-regex.md)
