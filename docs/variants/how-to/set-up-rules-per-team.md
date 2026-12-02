# How to set up rules per team

For: admins and team leads who want different rules for different projects, for
example one label scheme for the platform team and another for the web team.

This solves: creating a rule set for a team, choosing which projects it covers,
and understanding which rule set applies to which project.

A **rule set** is one YAML file with the rules of one team. Each project uses
exactly one rule set. One rule set is the **default rule set**. It has no
project list and applies to every project that has no rule set of its own. Every
other rule set lists its projects.

Unlock editing first. Click **Edit** in the top bar. A server and a Remote
profile ask for the admin password. A Local profile in VS Code or the desktop
app does not. See the [tutorial](../tutorials/4-make-insights-fit-your-labels.md#2-unlock-editing).

## See which rule set applies

1. Click **Edit** and open the edit bar.
2. If there is more than one rule set, the bar has a rule-set dropdown (it has no caption).
   Each entry reads in one of these ways:
   - `Platform (default)`: the default rule set.
   - `Web (3 projects)`: a rule set for three projects.
   - `Mobile (no projects)`: a rule set that covers no project. It is not used.
3. Choose one. The editors then show that rule set.
4. Click **Projects** in the edit bar. The window **Team & Projects** shows the
   team name and the projects. For the default rule set it lists the projects
   that fall under it, with their issue counts.

If there is only one rule set, the list is not shown.

## Create a rule set for a team

1. Click **More** in the edit bar, then **New team rule set**. The item is
   grey while you have unsaved changes. Save or discard them first.
2. In **New rule set**, type the **Team name**. The text above it says which
   rules the new set copies: `The new rule set starts as a copy of the default
   rules.` or `... the rules of <team>`. It copies the rule set you had selected.
3. Tick the **Projects** of the team. A project that belongs to another rule
   set is grey and reads `used by <team>`. If a project is not in the list, type
   its number under **Add a project by its number** and click **Add**. The
   number is the project ID that GitLab shows on the project page.
4. Click **Create**. The button stays grey until you have a team name and at
   least one project.

Insights saves the new rule set at once, without **Save & apply**, and the notice
says `Created. The dashboard has been recalculated.` The file name is made from
the team name: lowercase, with other characters turned into `-`. `Platform
Team` becomes `platform-team`. If the name is taken, Insights adds `-2`, `-3` and
so on.

Now change the new rule set as in [Map labels to types, priorities and
impact](map-labels-to-types-priorities-impact.md) and [Define workflow
stages](define-workflow-stages.md).

## Move projects between rule sets

1. Select the rule set you want to change in the rule-set dropdown.
2. Click **Projects**.
3. Tick or untick projects in **Projects**. A project that another rule set
   uses is grey. Untick it there first.
4. Click **Save & apply**.

A project you remove from a rule set falls back to the default rule set.

## Change the default rule set

The default rule set is the one with an empty project list. In the form you
cannot give it projects, and you cannot delete it. To make another rule set the
default, you need the YAML. Say you want rule set `web` to become the default
and `platform` is the default now:

1. Open `platform` and add a `project_ids` list with the projects it should
   keep. Use projects that `web` does not list. Save with **Save YAML**.
2. Open `web` and set `project_ids: []`. Save.

The order matters. Insights allows only one rule set with an empty project list at
any time, and a project may be listed in only one rule set. See [Edit the YAML
directly](edit-the-yaml-directly.md).

If no rule set covers the remaining projects, the window shows `No rule set
covers the remaining projects. Projects that are not ticked anywhere are shown
without types and stages.`

## Delete a rule set

1. Select the rule set. Open **Projects**.
2. Click **Delete this rule set**. The button is grey while you have unsaved
   changes: `Save or discard your changes first.`
3. Confirm the question `Delete the rules of "<team>"? Its projects will use
   the default rules. This is applied immediately.`

Before Insights deletes the file, it keeps a copy in the `.history` folder next to
the rules. The editor has no button to restore a deleted rule set. To bring it
back, import that copy with **More**, then **Import YAML**. See [Share rules
between instances](share-rules.md) for the import steps. Insights refuses to
delete the default rule set (`The rule set that applies to all other projects
cannot be deleted.`) and the last rule set (`The last rule set cannot be
deleted.`).

## Things that can go wrong

| Message | What it means |
|---|---|
| `Project 12 already belongs to Platform.` | Another rule set has this project. Remove it there first. |
| `Choose at least one project. Another rule set already covers all remaining projects.` | Only one rule set can be the default. Give this one a project. |
| `Another rule set uses this team name. The dashboard will show both as one team.` | A hint, not an error. The team filter lists a name once. Choose another name if you want two teams. |
| `This rule set has no projects, so it is not used. Tick its projects, or delete it.` | A rule set that is not the default needs projects. |
| `These rules were changed by someone else. Reload to see the latest version.` | Someone saved the same rule set after you opened it. Click **Reload latest**. Your unsaved changes are lost. |

The server checks the same things when you save and may word them a little
differently, for example `Project 12 is already used by the rule set
'platform'.` See [Troubleshooting](troubleshooting.md#a-rule-file-is-ignored-or-two-rule-sets-clash).

## Colours belong to the default rule set

Only the default rule set sets colours. In another rule set, **Rule colours**
says `Default rule colours are shared by all teams. Edit them in the default rule
set.` See [Change colours](change-colours.md).

## Rules belong to the instance

A Local profile, a server and a Remote profile each have their own rule sets.
Creating a rule set on one does not change another. To copy rules, see [Share
rules between instances](share-rules.md).

## Related pages

- [How rules shape the view](../explanation/how-rules-shape-the-view.md#one-rule-set-per-project)
- [Rules YAML reference](../reference/rules-yaml.md#project_ids-and-team)
