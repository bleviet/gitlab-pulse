# Rules YAML reference

For: admins and advanced users who write or review rule files, and anyone who
needs to look up a key, a default or an error message.

This page lists every key of a rule file, its type and default, how matchers
work, in which order Insights checks things, and the messages you can see. For
steps, see [Edit the YAML directly](../how-to/edit-the-yaml-directly.md). For the
reasoning, see [How rules shape the view](../explanation/how-rules-shape-the-view.md).

A **rule set** is one rule file: one team's rules. A **label matcher** or **title
matcher** is one text entry that says which labels or titles match.

## File basics

- One rule set is one file named `<name>.yaml`. The name uses lowercase letters,
  digits, `-` and `_`, and starts with a letter or digit. Another name loads,
  but the app cannot open it for editing.
- The text is UTF-8 YAML, read like Python's `yaml.safe_load` (YAML 1.1). `y`
  and `n` are plain text, `yes`, `no`, `on`, `off`, `true` and `false` are
  booleans, and unknown tags are errors. Tabs cannot indent.
- The top level must be a mapping (`key: value` lines). An empty file means "all
  defaults".
- Every key is optional. A key that Insights does not know is ignored.
- Strings are strings. A number or boolean where a string is expected is an
  error, so quote labels such as `"2024"` or `"No"`.
- Where the files live: [Data locations](data-locations.md).

## Keys at a glance

| Key | Type | Default | What it does |
|---|---|---|---|
| `project_ids` | list of integers | `[]` | Projects this rule set applies to. Empty: the default rule set. |
| `team` | string | `"default"` | Team name. Shown in the team filter. |
| `classification` | mapping | none | Types, impact and priority. |
| `contexts` | mapping | no rules | Groups for the context filter. |
| `workflow` | mapping | no stages | Board columns. |
| `validation` | mapping | see below | Stale limit and quality checks. |
| `colors` | mapping | none | Colour overrides. |
| `label_mappings`, `title_patterns` | mappings | none | Old keys. See [Old keys](#old-keys). |

## Matchers

Used in `labels` and `title` lists. One entry is one matcher.

| Form | Meaning |
|---|---|
| `text` | The whole label or title equals `text`. |
| `exact:text` | Same. Needed only when the text itself starts with a prefix. |
| `contains:text` | `text` is found inside. |
| `regex:pattern` | `pattern` is found inside (a search, not a full match). |

All forms are case sensitive. A matcher that is empty or only spaces after the
prefix is refused when you save in the app. A `regex:` pattern is Python style,
and some forms are rejected. See [Regex support](#regex-support). A pattern that
is rejected never matches. A `label` matcher is compared with each label of the
issue. A `title` matcher is compared with the title. A list matches when any
entry matches. For examples and steps, see [Match titles and use
regex](../how-to/match-titles-and-regex.md).

Inside YAML strings, `\d` needs single quotes (`'regex:\d+'`) or a doubled
backslash in double quotes (`"regex:\\d+"`).

## Regex support

A **regex** (regular expression) is a short pattern that describes text. Write
patterns in Python style. Insights reads them with its own translation and rejects
what it cannot translate for sure. A pattern is matched as a search: it matches
when it is found anywhere in the text.

**Works:**

- Character classes and the usual escapes: `\d`, `\D`, `\w`, `\W` (outside a
  `[...]`), `\s`, `\S`, `\b`, `\B`, `\A`, `\Z`, `\n`, `\t`, `\xhh`, `\uhhhh`.
  `\d`, `\w` and `\b` understand letters and digits of all languages, as in
  Python.
- Groups: `(...)`, `(?:...)`, named groups `(?P<name>...)` and `(?P=name)`,
  look-ahead `(?=...)` and `(?!...)`, look-behind `(?<=...)` and `(?<!...)`,
  comments `(?#...)`, and numbered back references such as `\1`.
- Quantifiers `*`, `+`, `?`, `{n}`, `{n,m}`, `{,m}` and the lazy forms `*?`,
  `+?`, `??`.
- Flags at the very start of the pattern: `(?i)` for any case, `(?m)` for
  line mode, `(?s)` so that `.` matches a new line, `(?u)` (accepted, no
  effect). You can combine them: `(?im)`.

**Rejected** (the pattern never matches, and Insights stops you from saving it):

| You wrote | Insights says |
|---|---|
| `(?>...)` | `atomic groups (?>...) are not supported` |
| `a*+`, `a++` | `possessive quantifiers are not supported` |
| `(?i:...)` | `scoped inline flags (?flags:...) are not supported` |
| `a(?i)b` | `global inline flags must be at the start of the pattern` |
| `(?x)`, `(?a)`, `(?L)` | `verbose mode (?x) is not supported`, `inline flag (?a) is not supported` |
| `(?<name>...)` | `(?<name>...) is not valid Python syntax; use (?P<name>...)` |
| `(?(1)a\|b)` | `conditional groups (?(id)yes\|no) are not supported` |
| `\N{name}` | `\N{name} escapes are not supported` |
| `\p{L}`, `\h`, `\z`, `\e` | `bad escape \p` (and so on) |
| `[\W]` | `\W inside a character set cannot be translated` |
| `[abc` | `unterminated character set` |
| `(abc`, `a)` | the browser's message, such as `Unterminated group` |

In the editor the message appears under the chip as `This advanced pattern is
not valid: <reason>.` and **Save & apply** stays grey until you fix it. If you
edit a rule file on disk and write a pattern Insights rejects, Insights still loads the
file. Only that one pattern never matches.

## `project_ids` and `team`

```yaml
project_ids: [101, 102]
team: "Platform"
```

- `project_ids`: integers. A string of digits such as `"101"` is accepted as a
  number. An empty list makes this the **default rule set**: it applies to every
  project that no other rule set lists.
- A project may appear in only one rule set. Only one rule set may have an empty
  list. If a file breaks this, see [Which rule set applies](#which-rule-set-applies).
- `team`: text shown in the team filter and stored on each issue as its team. It
  must not be empty when you save in the app. Two rule sets with the same team
  name show up as one team.

## `classification`

```yaml
classification:
  type:
    Bug:
      labels: ["bug", "contains:defect"]
      title: ["contains:crash"]
    Feature:
      labels: ["feature"]
  impact:
    High:
      labels: ["severity::high"]
  priority:
    P1:
      labels: ["P1"]
    P2:
      labels: ["P2"]
```

- Structure: category name, then value name, then `labels` and `title`, both
  lists of matchers with default `[]`.
- The dashboard uses the categories `type`, `impact` and `priority`. An old
  category `severity` is renamed to `impact` when there is no `impact`.
- **Order is meaning.** For each category, Insights checks the values from top to
  bottom, and an issue gets the first value for which any label matcher or any
  title matcher matches. An issue that matches no value has no value in that
  category and shows as `Unset`.
- For `priority`, the position of a value is its rank. The first is the most
  urgent.
- The form editor shows title matchers for `type` only. In YAML you can use
  `title` in every value, and the engine honours it.
- A value name must not be empty. In the form, names in one list must be unique.
  In a YAML file, a name that appears twice under one category is a duplicate
  key: Insights keeps the last one.

## `contexts`

```yaml
contexts:
  require_assignment: false
  rules:
    - name: "Customers"
      labels: ["contains:customer::"]
    - name: "Database"
      title: ["contains:sql"]
```

| Key | Type | Default | Meaning |
|---|---|---|---|
| `rules` | list | `[]` | Context rules. |
| `rules[].name` | string, required | none | Name of the rule. Must be unique and not empty on save. |
| `rules[].labels` | list of matchers | `[]` | A label that matches gives the issue a context named like the **label**. |
| `rules[].title` | list of matchers | `[]` | A title that matches gives the issue a context named like the **rule**. |
| `require_assignment` | boolean | `false` | Flag issues that match no rule with `MISSING_CONTEXT`. |
| `method`, `patterns` | old keys | none | See [Old keys](#old-keys). |

An issue can match several rules and gets several contexts. Order does not
matter.

## `workflow`

```yaml
workflow:
  stages:
    - name: "To Do"
      labels: ["To Do"]
      type: "waiting"
      description: "Ready to start"
```

| Key | Type | Default | Meaning |
|---|---|---|---|
| `stages` | list | `[]` | The stages in order. |
| `stages[].name` | string, required | none | Stage name. Must be unique and not empty on save. |
| `stages[].labels` | list of matchers | `[]` | Labels that put an issue in this stage. Labels only, no title. |
| `stages[].type` | string | `"waiting"` | The kind: `active`, `waiting` or `completed`. The app refuses any other value on save. In the editor the buttons read **Active**, **Waiting**, **Done** (`completed` in the file), and a stage you add starts as `active`. |
| `stages[].description` | string | `""` | A short note. |

An open issue gets the first stage in the list whose labels match. No match:
`Backlog` (kind `waiting`, position 0). If the list has at least one stage, a
closed issue is `Done` (kind `completed`) whatever its labels, after the last
stage. With no stages, every issue is `Backlog`.

## `validation`

```yaml
validation:
  stale_threshold_days: 30
  max_cycle_time_days: 90
  required_labels:
    Bug: ["contains:severity"]
  required_fields:
    Bug: ["assignee", "milestone"]
```

| Key | Type | Default | Meaning |
|---|---|---|---|
| `stale_threshold_days` | integer | `30` | An open issue is stale when it was last updated more than this many whole days ago. At least 1. |
| `max_cycle_time_days` | integer | `90` | Limit for the cycle time, which is the whole days from creation to closing. At least 1. A closed issue with a longer cycle time is flagged: `EXCEEDS_CYCLE_TIME`. |
| `required_labels` | mapping, type name to list of matchers | `{}` | Open issues of this type need a label that matches each matcher. Finding: `MISSING_LABEL`. |
| `required_fields` | mapping, type name to list of field names | `{}` | Open issues of this type need these fields filled. Finding: `MISSING_FIELD`. The form offers `assignee`, `milestone`, `description`, `impact`, `priority`. A name that is not a field of the issue is skipped. |

The type names in `required_labels` and `required_fields` are the value names of
`classification.type`. Both keys need a `type` category in the same rule set. If
the rule set has `required_labels` or `required_fields` but no `type` category,
and the project has at least one open issue, Insights cannot apply the rules. The
whole project is left out of the dashboard, closed issues included. A banner
below the top bar names the team and the reason, and the freshness popover shows
`Not shown: <reason>` on the row of the project. The reason reads `The rules of
team '<team>' could not be applied: required_labels needs a type classification,
but the rule set defines none.` (`required_fields` for the other key). Add a
`type` category or remove the two keys.

Other findings Insights makes for open issues, without a key to set:
`CONFLICTING_LABELS` (more than one label that starts with `type::bug`,
`type::feature` or `type::task`), `ORPHAN_TASK` (a task whose parent does not
exist in the data), and `MISSING_CONTEXT` (see `require_assignment`).

`max_cycle_time_days`: an open issue has no cycle time, so only a closed issue
can exceed the limit. The check compares each cycle time with the limit and
flags the issue when the cycle time is larger. Required labels and fields,
conflicting labels and orphan tasks are checked for open issues only.

### Where the findings show

The findings `MISSING_LABEL`, `MISSING_FIELD`, `ORPHAN_TASK`,
`EXCEEDS_CYCLE_TIME` and `MISSING_CONTEXT` show as hints. An issue can have
several. `CONFLICTING_LABELS` is the exception: it has no hint of its own, because
the hint `Mixed type labels` already covers it.

| Finding | Hint text | Summary pill |
|---|---|---|
| `MISSING_LABEL` | `Missing required label: <matcher>` | `Missing label` |
| `MISSING_FIELD` | `Missing <field> (required for <type>)` | `Missing field` |
| `ORPHAN_TASK` | `Task references non-existent parent: <number>` | `Orphan task` |
| `MISSING_CONTEXT` | `Issue not assigned to any context/project` | `No context` |
| `EXCEEDS_CYCLE_TIME` | `Cycle time <n> d exceeds <limit> d` | `Over cycle time` |

- **Table and drawer.** The hints show in the column **Quality hints** of the
  table (the column appears when at least one issue on the page has a hint) and
  in the issue drawer. Board cards show only the stale mark.
- **Issue Quality Signals.** The chart has one bar for each finding that flags an
  open issue, next to the bars for mixed classification, no assignee and no
  milestone. The bars are named `Missing Label`, `Missing Field`, `Orphan Task`,
  `Missing Context` and so on. Click a bar to filter the list. The chart counts
  open issues only, so `EXCEEDS_CYCLE_TIME` does not appear there.
- **Summary pills.** With the charts hidden, the group **Hints** of the summary
  bar has a pill for each finding, with the label in the table above. A pill shows only while at least one issue has the
  finding. The pills for `Missing label`, `Missing field`, `Orphan task` and `No
  context` count open issues. `Over cycle time` counts closed issues, and
  clicking it shows closed issues.
- **Effect preview.** The **Quality** editor and the import preview list the
  findings under `Issues flagged`.

If `required_fields` asks for `milestone` or `assignee` and an open issue has
none, the issue gets `Missing milestone (required for Bug)` or `Missing assignee
(required for Bug)`. This replaces the hint that Insights otherwise shows for an
open issue without a milestone (`Missing milestone`) or without an assignee
(`Unassigned owner`), so the issue shows one hint and the chart has one bar for
the cause. An open issue of a type that the rule does not cover keeps the
built-in hint.

The stale flag shows on cards, in the table and in the drawer. See [Set the stale
limit and quality checks](../how-to/set-quality-checks.md).

## `colors`

```yaml
colors:
  light:
    bug: "#b51c3c"
  dark:
    bug: "#f5576c"
  global:
    p1: "#dd2476"
```

- Three shapes. A section `light` or `dark` colours one theme. A section `global`
  colours both. A key directly under `colors` also colours both.
- Order of precedence, strongest first: the theme section, then `global` or the
  direct key, then the built-in colour. If `global` and a direct key set the same
  colour, the one that comes later in the file wins.
- Keys are compared in lower case and without spaces at the ends. The key of a
  value is its name in lower case: `Bug` is `bug`.
- A colour is `#` and 3 or 6 hex digits: `#1a7` or `#1a7a62`. Names such as
  `red` are refused on save.
- Only the default rule set's `colors` are used. That is the rule set with an
  empty `project_ids` (the first by file name, if there are several). If there is
  none, it is the rule set with the team `default`, and if there is none, the
  first rule set by file name. Other rule sets may have the key, but it has no
  effect on the dashboard.
- Built-in keys: `bug`, `feature`, `task`, `epic`, `active`, `waiting`,
  `completed`, `stale`, `opened`, `closed`, `primary`, `accent`, `neutral`,
  `critical`, `high`, `medium`, `low`, `unset`, `p1`, `p2`, `p3`,
  `ms_complete`, `ms_incomplete`, `ms_on_track`, `ms_overdue`, `ms_highlight`,
  `ms_unscheduled`, `now_marker`. Any other key is used for a value of that
  name, such as a priority `urgent`.

## Old keys

Insights still reads these and turns them into the new form. When the form editors
save the file, they are written in the new form and the old keys are gone. **Save
YAML** keeps your text as you wrote it.

| Old key | Becomes |
|---|---|
| `label_mappings.type`, `.impact`, `.severity`, `.priority`: label to value | Label matchers in `classification.type`, `.impact`, `.impact`, `.priority`. |
| `title_patterns.type`: value to list of words | `contains:<word>` title matchers in `classification.type`. |
| `contexts.patterns`: list of `prefix` and `alias` | One context rule per entry, named `alias`, with the label matcher `contains:<prefix>`. Only used when `contexts.rules` is empty. |
| `contexts.method` | Read and ignored. |
| `classification.severity` | `classification.impact`, when `impact` is missing. |

The first two apply only when the file has no `classification`.

## Which rule set applies

1. The rule set that lists the project in `project_ids`.
2. Otherwise the default rule set: the one with an empty `project_ids`. If several
   files have an empty list, the one whose file name comes first is used. The
   others are not used. The edit bar lists each of them as a file with no effect,
   and saving in the app refuses a second default.
3. Otherwise a built-in empty rule set: no types, no impact, no priority, and
   all issues in `Backlog`.

Files are read in file name order. If a file lists a project that an earlier file
already has, or lists the same project twice, the whole file is ignored, and the
effect preview refuses to run with `Two rule files claim the same project, so the effect cannot be
calculated. Ask the person who maintains the rule files to fix this.` Both cases
are shown in the edit bar. See [Files with no effect](#files-with-no-effect).

Until the rules folder has a `*.yaml` file, Insights uses the template
`packages/core/templates/rules/default.yaml`.

## What the shipped template sets

`default.yaml` has `project_ids: []` and `team: "default"`; types `Bug`,
`Feature`, `Task`, `Epic` with labels such as `type::bug` and the title words
listed below; impact `Critical`, `High`, `Medium`, `Low` from
`impact::*` and `severity::*`; priority `P1`, `P2`, `P3` from `priority::1`,
`priority::2`, `priority::3`; context rules `ProjectA` and `ProjectB`; stages
`Architecture`, `Implementation`, `Review`, `Testing`, `Done`; and light and dark
colours. It has no `validation` section, so the stale limit is 30 days and the
cycle limit is 90.

The title words of the template are regex matchers. Each one is a whole word and
ignores upper and lower case: `(?i)` at the start ignores case, and `\b` on
both sides means the word must stand alone. So `fix` matches `Fix login` but not
`prefix` or `fixture`.

- `Bug`: `regex:(?i)\bbugs?\b`, `regex:(?i)\bfix(es|ed)?\b`,
  `regex:(?i)\berrors?\b`, `regex:(?i)\bcrash(es|ed)?\b`
- `Feature`: `regex:(?i)\bfeatures?\b`, `regex:(?i)\benhancements?\b`
- `Task`: `regex:(?i)\btasks?\b`, `regex:(?i)\brefactor(s|ed|ing)?\b`
- `Epic`: none

The words are `bug`, `fix`, `error`, `crash`, `feature`, `enhancement`, `task`
and `refactor`, with the endings shown. For example, `Crash when
saving`, `App CRASHES on start` and `Refactoring the cache` match. `Padding in
prefix` matches none of them. Earlier template versions used `contains:`
matchers, which are case sensitive and match inside other words. They also had
the words `add`, `update` and `clean`. These verbs appear in titles of every
type, so they are removed.

The order still decides. Insights checks the types from top to bottom, and a row
matches by label or by title word. An issue with the label `type::feature` and the
title `Fix login` is a `Bug`, because the `Bug` row comes first and `fix` matches
its title word. Remove the title words of a row if you want its labels alone to
decide.

A rule set that you saved earlier keeps its own matchers. Insights does not change
saved files. To use the words of the template in a saved rule set, load the
template entry under **More**, then **Earlier versions**. See [Edit the rules YAML
directly](../how-to/edit-the-yaml-directly.md#earlier-versions).

## Messages

### When a file cannot be loaded

The file is ignored. While editing is unlocked, the edit bar shows one line for
the file: `<file> could not be read and is ignored: <reason>`. The reason is the
message of the YAML parser or of the type check, with line breaks removed and cut
after about 240 characters. The ignored file is not in the rule-set dropdown. The
button **Edit YAML** next to the line opens the text of the file in a window
titled `Fix <file>`, so you can correct it and save. You can also import a
corrected file with **More**, then **Import YAML**, or save YAML text that has the
same error. The message then reads `Invalid rule structure (<path>: <message>).`
or `YAML syntax error: <detail>`. The messages come from the YAML parser or from
the type check:

| Message | Cause |
|---|---|
| `Field required` | `name` is missing in a stage or a context rule, or `prefix` or `alias` in a context pattern. |
| `Input should be a valid string` | A number, boolean or list where text belongs. Quote it. |
| `Input should be a valid integer` | A `project_ids` entry or a day count that is not a whole number. |
| `Input should be a valid list` or `... dictionary` | The wrong shape, such as a text where a list belongs. |
| `Input should be a valid dictionary or object` | The file is a list or a plain text at the top level. |
| `Input should be a valid boolean` | `require_assignment` is not true or false. |
| YAML syntax text, such as `Tabs are not allowed as indentation` or `Invalid escape sequence \d` | The text is not valid YAML. |

### Files with no effect

A file can be valid and still have no effect. The edit bar lists it with the
reason and no **Edit YAML** button, because the normal editors open it. The same
text is in `load_errors` of the answer to `GET /api/rules`, under the file name.

| Cause | Message |
|---|---|
| A project is also in an earlier file, or twice in the same file | `Project 101 is claimed by both 'ops-team.yaml' and 'zz-clash.yaml'. 'zz-clash.yaml' has no effect until the conflict is resolved.` |
| A second file with an empty `project_ids` | `'zz-second.yaml' applies to all other projects, like 'default.yaml', which comes first. 'zz-second.yaml' has no effect until it lists project ids or 'default.yaml' does.` |

The file names in the examples change with your files. Files are taken in file
name order, so the later file is the one without effect. When you save such a file
in the app, the notice `Saved. The dashboard has been recalculated.` (or `YAML
saved. ...`) becomes a warning and ends with this reason. The file is saved, but
it changes nothing until you resolve the conflict.

### When you save in the app

Saving from the forms, **Save YAML** and **Import YAML** run the same checks.
The form also checks while you type, with shorter texts (shown second).

| Check | Message | Form text |
|---|---|---|
| Empty team | `Give this rule set a team name.` | same |
| Empty matcher | `This match text is empty. Enter text or remove it.` | `Enter a value to match.` |
| Regex rejected | `This advanced pattern is not valid: <reason>.` | shown by the preview |
| Empty value, stage or context name | `Every value needs a name.`, `Every stage needs a name.`, `Every context needs a name.` | `Give this a name.`, `Give this stage a name.` |
| Duplicate name | `There is more than one stage named 'X'.`, `There is more than one context named 'X'.`, `There is more than one value named 'X' in 'type'.` | Stages: `"X" is already used. Stage names must be unique.` Values and contexts: `"X" is already used. Names must be unique.` |
| Bad stage kind | `Choose one of: active, waiting, completed.` | `Choose Active, Waiting or Done.` |
| Day count below 1 | `Enter at least 1 day.` | `Enter a whole number of days, 1 or more.` |
| Project in two rule sets | `Project 12 is already used by the rule set 'web'.` | `Project 12 already belongs to Web.` |
| Two default rule sets | `The rule set 'web' already applies to all other projects. Only one rule set can do that.` | `Choose at least one project. Another rule set already covers all remaining projects.` |
| Bad colour | `Enter a colour as # followed by 3 or 6 letters or digits, for example #1a7a62.` | `Enter a colour like #1a2b3c.` |
| Colour cannot be read | `This colour setting cannot be read.` | same |
| Bad rule set name | `Rule set names may only use lowercase letters, digits, '-' and '_'.` | `Use lowercase letters, digits, '-' and '_'.` |
| Name exists (create) | `Rule set 'x' already exists.` | same |

With several problems, the answer starts with `N problems need fixing before
these rules can be saved.` (`1 problem needs fixing ...` for one) and lists each
problem with its path, such as `workflow.stages.2.type`.

Other messages:

| Message | Cause |
|---|---|
| `YAML syntax error: <detail>` | Save YAML: the text is not valid YAML. |
| `YAML root must be a mapping (key: value pairs), not a list or scalar.` | Save YAML: wrong top level. |
| `Invalid rule structure (<path>: <detail>).` | Save YAML: a type error, as in the first table. |
| `These rules were changed by someone else. Reload to see the latest version.` | The file changed after you loaded it (HTTP 409). |
| `Rule set 'x' does not exist.` | No file with that name (HTTP 404). |
| `The rule set that applies to all other projects cannot be deleted.` / `The last rule set cannot be deleted.` | Delete refused (HTTP 422). |
| `This version does not exist.` | Earlier version not found. |
| `The rules of team '<team>' could not be applied: <reason>` | The dashboard leaves the project out. A banner and the freshness popover show the text. See [`validation`](#validation). |

## Related pages

- [Label suggestions](label-suggestions.md)
- [Set the stale limit and quality checks](../how-to/set-quality-checks.md)
- [Edit the YAML directly](../how-to/edit-the-yaml-directly.md)
- [Match titles and use regex](../how-to/match-titles-and-regex.md)
- [Data locations](data-locations.md)
