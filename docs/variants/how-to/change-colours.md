# How to change colours

For: people who run Insights and want other colours for issue types, priorities,
impact levels, stage kinds or milestones.

This solves: setting a colour for each value in the rules, for the light and for
the dark theme.

## Two kinds of colour

Insights has two separate places for colour. Pick the right one.

| What you want to change | Where | Who sees it |
|---|---|---|
| Background, text, borders, fonts, the look of the whole page | The palette button in the top bar, window **Appearance** | Only you. It is a personal setting in your browser or in the app. |
| The colour of data: a type such as `Bug`, a priority such as `P1`, an impact level, a stage kind, a milestone state | The rules, described on this page | Everyone who looks at the same server or profile. |

In plain words: the **Appearance** window changes how Insights looks to you. The
rule colours change what a value means in the charts, for everybody.

A catch: if you choose a colour theme other than the default in **Appearance**,
that theme brings its own colours for types, priorities and impact. They go on
top of the rule colours for you. Your changes in the rules may then seem to
have no effect. Switch back to the theme `Bahonavi Insights` to see the rule
colours.

## Only the default rule set sets colours

All teams share one set of colours. It comes from the default rule set, which is
the one that applies to all projects without a rule set of their own. If you
open another rule set, the window **Rule Colours** says `Default rule colours
are shared by all teams. Edit them in the default rule set.` Click **Go to the
default rule set**.

## Unlock editing

Click **Edit** in the top bar. A server and a Remote profile ask for the admin
password. A Local profile in VS Code or the desktop app does not. See the
[tutorial](../tutorials/4-make-insights-fit-your-labels.md#2-unlock-editing).

## Change one colour from its row

1. Select the default rule set, if you have more than one.
2. Open the list: **Open Mix** for types and priorities, **Impact** for impact.
3. Click the round colour dot to the left of the row name. A colour picker opens.
   The dot sets the colour for the theme you are looking at now, light or dark.
   Switch the theme in **Appearance** to set the other one.
4. To go back to the built-in colour, click the small reset button next to the
   dot.
5. Click **Save & apply**.

The dot is read-only until the row has a name. It is also read-only in every
rule set except the default one. The tooltip says `Name this item first to pick a
colour` or `Colours are shared across teams (edit in the default rule set)`.

## Change colours in the table

1. Click **More** in the edit bar, then **Rule colours**. The window is called
   **Rule Colours**.
2. Find the value. The tables have the columns **Name**, **Light theme** and
   **Dark theme**. The groups are:
   - **Issue types**: `Bug`, `Feature`, `Task`, `Epic` and your own types.
   - **Impact**: `Critical`, `High`, `Medium`, `Low`, `Unset` and your own.
   - **Priority**: `P1`, `P2`, `P3` and your own.
   - **Stage kinds**: active stages, waiting stages, completed stages, stale
     issues.
   - **Open and closed**.
   - **Milestones**: on track, overdue, complete, incomplete, highlighted, no
     due date, today marker.
   - **General**: brand accent, secondary accent, neutral.
3. In a cell, use the colour picker, or type a code such as `#1a7a62` in the
   text field. A short code such as `#1a7` is accepted and becomes `#11aa77`.
   The small `Aa` shows the result.
4. To undo, click the reset button of the cell. Its tooltip is `Reset to the
   brand colour`.
5. Click **Save & apply**.

A value that has no built-in colour, such as a priority you named `Urgent`,
shows `Automatic` and a **Choose** button. Until you choose a colour, Insights picks
one for it. For priorities the pick depends on the position of the row: the top
row gets the first colour of a fixed list.

## How a value finds its colour

The colour key is the row name in lower case, with spaces at the ends removed.
The row `Bug` uses the key `bug`. The row `P1` uses `p1`. A row named `Critical`
in the priority list uses the same key as the impact level `Critical`. The
window then shows a note like `"Critical" uses the same colour as Impact
"Critical".`

## Wrong colours

A colour must be `#` followed by 3 or 6 letters or digits (0 to 9, a to f). In
the table you see `Enter a colour like #1a2b3c.` The server says `Enter a colour
as # followed by 3 or 6 letters or digits, for example #1a7a62.` Colour names
such as `red` are not accepted.

If an old setting cannot be read, the window lists it under `Some colour
settings cannot be used` with a **Remove this setting** button.

## In YAML

```yaml
colors:
  light:
    bug: "#b51c3c"
    p1: "#b51c3c"
  dark:
    bug: "#f5576c"
    p1: "#dd2476"
```

You can also use a `global` section that applies to both themes, or put keys
straight under `colors` (also for both themes). The theme section wins over
`global`, and `global` wins over the built-in colour. See the [Rules YAML
reference](../reference/rules-yaml.md#colors).

## Related pages

- [Rules YAML reference](../reference/rules-yaml.md#colors)
- [Troubleshooting](troubleshooting.md#my-colour-changes-do-not-show)
