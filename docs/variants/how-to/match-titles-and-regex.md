# How to match titles and use regex

For: people who run Pulse and want a rule to match words in an issue title, or
labels that follow a pattern, such as `iteration-1`, `iteration-2` and so on.

This solves: writing label and title matchers with `exact:`, `contains:` and
`regex:`, and knowing which regex forms Pulse accepts.

A **label matcher** is one entry in a rule that says which labels match. A
**title matcher** does the same for the issue title. Matchers are plain text
with an optional prefix.

## The three kinds of matcher

| You write | Matches | Example | Matches the text |
|---|---|---|---|
| `bug` or `exact:bug` | The whole text is equal to `bug`. | `exact:p1-urgent` | `p1-urgent`, not `P1-urgent`, not `p1-urgent-now` |
| `contains:bug` | The text has `bug` somewhere inside. | `contains:project::` | `project::A`, `old-project::B` |
| `regex:<pattern>` | The pattern is found somewhere in the text. | `regex:^iteration-\d+$` | `iteration-42`, not `iteration-42::verify` |

Rules for all three:

- Upper and lower case count. `contains:bug` does not match `Bug`. For a match
  that ignores case, use a regex that starts with `(?i)`, such as
  `regex:(?i)bug`.
- Text you write without a prefix is an exact match. You need `exact:` only when
  the label itself starts with `regex:`, `contains:` or `exact:`.
- A matcher cannot be empty. In the form you see `Enter a value to match.` In
  the YAML editor, saving stops with `This match text is empty. Enter text or
  remove it.`
- The text is compared with the full label, for example `type::bug`. GitLab
  shows scoped labels as `type::bug`, and that whole text is the label.
- A regex finds a match anywhere in the text. To match the whole text, start with
  `^` and end with `$`.

## Where each kind of matcher can be used

| Place | Labels | Title |
|---|---|---|
| Types | yes | yes, with **+ Match title words** |
| Impact and priority | yes | in YAML only (key `title`) |
| Contexts | yes | yes, with **+ Match title words** |
| Workflow stages | yes | no |
| Required labels (quality) | yes | no |

## Add title words in the editor

1. Open the editor of the list, for example **Open Mix** with **Types**.
2. Under a row, click **+ Match title words**. A field `Add title word, press
   Enter…` appears.
3. Type a word and press **Enter**, or click **Add**. Pulse adds it as
   `contains:<word>`.
4. To add a pattern instead, type it between slashes, such as `/(?i)\bcrash\b/`,
   or start it with `regex:`. Pulse adds `regex:(?i)\bcrash\b`.

In a **label** field you can type the same: `/^iteration-\d+$/` shows the choice
`Regex pattern ^iteration-\d+$`. Press **Enter** to add it. You type a single
backslash. Pulse writes the YAML for you.

A title word written in YAML without a prefix must equal the whole title. Write
`contains:` in front, or the matcher almost never matches.

If you point at a chip and see `No issue matches this right now`, the matcher
matches no issue at the moment. Check the spelling and the case.

## What regex Pulse accepts

Write patterns in Python style. Pulse reads them with its own translation and
rejects what it cannot translate for sure.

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

**Rejected** (the pattern never matches, and Pulse stops you from saving it):

| You wrote | Pulse says |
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
not valid: <reason>.` and **Save & apply** stays grey until you fix it.

If you edit a rule file on disk and write a pattern Pulse rejects, Pulse still
loads the file. Only that one pattern never matches.

## Write patterns in YAML

Backslashes need care. In a YAML string with **double quotes**, `\d` is an
error. Use one of these:

```yaml
labels: ['regex:^iteration-\d+$']      # single quotes: write the pattern as it is
labels: ["regex:^iteration-\\d+$"]     # double quotes: double every backslash
```

If you write `"regex:^iteration-\d+$"` with double quotes and one backslash, the
file does not load, and Pulse reports `Invalid escape sequence \d`. The
shipped template has a commented example with one backslash in double quotes.
Do not copy it as it is.

Always put matchers in quotes. YAML turns `yes`, `no`, `on`, `off`, `true` and
`false` into true/false values, and a bare `2024` into a number. A rule file
with a label like `No` unquoted fails with `Input should be a valid string`.

## Examples

```yaml
classification:
  type:
    Bug:
      labels: ["bug", "contains:defect"]
      title: ["contains:crash", "regex:(?i)\\bnpe\\b"]
workflow:
  stages:
    - name: "In Progress"
      labels: ['regex:^iteration-\d+$']
      type: "active"
contexts:
  rules:
    - name: "Go"
      title: ['regex:(?i)\bgo\b']
```

## Related pages

- [Rules YAML reference](../reference/rules-yaml.md#matchers)
- [Troubleshooting](troubleshooting.md#a-regex-is-rejected)
