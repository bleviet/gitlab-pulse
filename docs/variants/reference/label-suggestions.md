# Label suggestions

For: people who want to know which of their labels the **Suggest** button
recognises, and what row it proposes.

This page lists the scopes and words that Pulse knows for types, impact,
priorities and stages. For the steps, see [Map labels to types, priorities and
impact](../how-to/map-labels-to-types-priorities-impact.md) and [Define workflow
stages](../how-to/define-workflow-stages.md).

A **scoped label** is a GitLab label with `::` in its name, such as
`type::bug`. The text before `::` is the scope. The whole text is the label.

## How a label is read

Pulse looks at each label on your issues that no rule uses yet. It does not
suggest a label when a row already covers it with an exact or `contains:`
matcher.

1. **A scoped label** (`scope::value`). If the scope belongs to the list, the
   value becomes the row name. Other scoped labels are not suggested.
2. **A plain label** (no `::`). Pulse changes the label to lower case, treats
   `-`, `_`, `:` and spaces as the same thing, and looks the result up in the
   word lists below.

The row name from a scoped label is made from the value: `-` and `_` become
spaces, and each word gets a capital letter. `type::user-story` gives `User
Story`. For priorities, a number becomes `P` and the number: `priority::2` gives
`P2`. The value `backlog` is never suggested as a stage, because `Backlog` is
built in.

If a row with the same name exists (upper and lower case do not matter), the
label is added to that row, and the suggestion line ends with `added to the
existing row`. Otherwise Pulse makes a new row at the end of the list. The label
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
| `done`, `closed`, `resolved` | `Done` | completed |
| `released` | `Released` | completed |

A label such as `To Do` is not on this list. Add it with **Add to…**.

For a scoped stage label, Pulse takes the kind from the value. The words `done`,
`closed`, `released`, `complete` and `completed` give a completed stage. The
words `review`, `test`, `testing`, `qa`, `verify`, `validation`, `blocked`,
`waiting`, `ready`, `backlog`, `todo`, `to do` and `open` give a waiting stage.
Every other value gives an active stage.

## Order of the suggestions

Suggestions are listed by a fixed order that follows a typical workflow. Impact
goes from critical to low. Priorities go `P1`, `P2`, and so on. Stages go from
backlog-like words, through design, doing, review and test, to done. Types are
sorted by name.

## Related pages

- [Rules YAML reference](rules-yaml.md)
- [Match titles and use regex](../how-to/match-titles-and-regex.md)
