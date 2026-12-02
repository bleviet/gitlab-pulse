# How to share rules between instances

For: admins and team leads who want the same rules in more than one place, for
example on a server and in a Local profile.

This solves: copying a rule set from one Insights instance to another with export
and import. Import makes a copy. It does not keep the two in sync.

An instance is one server, or one Local profile. You can also export from a
Remote profile, because it shows the server's rules.

## Export a rule set

1. Click **Edit** in the top bar to unlock rule editing.
   - On a server (browser) or a Remote profile, enter the admin password and click
     **Authenticate**.
   - On a Local profile there is no login.
2. If the instance has more than one rule set, choose one in the rule-set
   dropdown of the edit bar.
3. Click **More**, then **Export YAML**.
4. Save the file.
   - In a browser, the file downloads as `<rule set name>.yaml`.
   - In VS Code and the desktop app, a save dialog opens, because the page
     cannot download files itself.

## Import a rule set

1. Switch to the instance that should receive the rules (a different profile,
   or open the other server). Click **Edit** to unlock editing. Save or
   discard any unsaved change first. **Import YAML** is greyed out while you
   have unsaved changes.
2. Click **More**, then **Import YAML**. The **Import rules (YAML)** dialog
   opens.
3. Under **YAML file**, choose the file.
4. Check **Rule set name**. Insights fills it from the file name. Use lowercase
   letters, digits, `-` and `_`. The name must start with a letter or digit.
5. Read the preview. Insights checks the file like a saved rule set and shows how
   many issues it affects and which counts change, for example
   `Open: 12 -> 9 (-3)`. If the file has problems, they are listed and the
   button stays off.
6. Click **Import**. If the name already exists, the button reads **Replace**.

After the import, the dashboard is recalculated with the new rules. If you
replaced a rule set, the old version stays available under **More**, then
**Earlier versions**. The list shows the versions you saved and the version that
ships with Insights. A saved copy that is the same as the shipped version is not
listed twice.

## Things to know

- If a Remote profile is active, Import writes to the server's rules (after the
  admin login), not to your computer.
- Import is a copy. If you change the source file later, nothing changes here.
- A rule file may name `project_ids`. Project IDs belong to one GitLab. If you
  import rules from another GitLab, check them in the preview and in the
  **Projects** editor.
- A new Local profile starts from the shipped `default.yaml` template. Import is
  the way to start it from your team's rules instead.

For the reasons behind the copy model, see [Instances and
data](../explanation/instances-and-data.md). To change a rule set before or after
a copy, see [Edit the rules YAML directly](edit-the-yaml-directly.md).
