# How to edit the rules YAML directly

For: admins and advanced users who want to change a rule set as text, keep
comments in it, or work with the files on disk.

This solves: editing a rule set in the app's YAML editor, editing the files on
disk, and going back to an earlier version.

A **rule set** is one YAML file with the rules of one team. YAML is a plain text
format with `key: value` lines and indentation. Every key is listed in the
[Rules YAML reference](../reference/rules-yaml.md).

## Choose the way

| Way | Keeps your comments | Checks your text before it saves | Needs |
|---|---|---|---|
| **Edit YAML** in the app | Yes | Yes | Unlock editing |
| **Save & apply** in the form editors | No. Insights writes the file again. | Yes | Unlock editing |
| Edit the file on disk | Yes | No. Problems show up later. | Access to the folder |

The form editors write the whole file new each time. The file then starts with
the line `# Managed by the Insights for GitLab settings UI. Comments in this file are not
preserved.`, and Insights drops every key that it does not use, including old keys and keys it
does not know. If you keep comments
in a rule file, change it in the YAML editor and not in the forms.

## Edit in the app

1. Click **Edit** in the top bar.
   - On a server, or on a Remote profile, enter the admin password and click
     **Authenticate**.
   - On a Local profile in VS Code or the desktop app there is no login.
2. If there is more than one rule set, choose one in the rule-set dropdown of the edit bar.
3. Click **YAML** in the edit bar, or **More** and then **Edit YAML**. The window
   **Edit YAML** shows the path of the file and the text.
4. Change the text. The **Tab** key inserts two spaces.
5. Click **Save YAML**, or press `Ctrl+S` (`Cmd+S` on a Mac).

The note under the text says: `Comments and formatting are preserved when saved
here.` After a good save you see `YAML saved. The dashboard has been
recalculated.`

Other buttons: **Copy** puts the text on the clipboard. **Reset** brings back
the text of the last save.

If you have unsaved changes in the form editors, Insights asks before it saves:
`You have unsaved changes in the UI editor. Saving YAML will replace them.
Continue?`

### When saving fails

Insights checks the text like it checks the forms. It shows the message and a list
of problems with the place of each in the file:

```text
2 problems need fixing before these rules can be saved.
  classification.type.0.labels.1: This match text is empty. Enter text or remove it.
  workflow.stages.2.type: Choose one of: active, waiting, completed.
```

In the path, the number after `classification.type` is the position of the row
in the list, starting at 0. See [Troubleshooting](troubleshooting.md#saving-fails)
for the other messages. If the text is not valid YAML, you get `YAML syntax
error: ...` or `Invalid rule structure (...)`.

If the message says `These rules were changed by someone else. Reload to see the
latest version.`, the file changed after you opened it. Click **Reload latest**.

## Edit the files on disk

The files are plain text. Find them with the table, then open them in any
editor.

| Variant | Folder |
|---|---|
| Web server | `<DATA_DIR>/rules/`. With the compose file or the `docker run` examples this is `./data/rules/` on the host. Inside the Docker image it is `/app/data/rules/`. |
| VS Code, Local profile | `<globalStorage>/profiles/<profile id>/rules/` |
| Desktop app, Local profile | `<app data folder>/profiles/<profile id>/rules/` |
| Remote profile | Not on your computer. The files are on the server. |

The exact folders per system are in [Data locations](../reference/data-locations.md).
The easiest way to find the right file is the path that the **Edit YAML** window
shows.

Rules for files on disk:

- The file name ends in `.yaml`. A file that ends in `.yml` is ignored. Use
  lowercase letters, digits, `-` and `_`, and start with a letter or a digit,
  such as `platform-team.yaml`. The file name without `.yaml` is the name of the
  rule set.
- Insights reads only the files directly in the folder. The folder `.history` is
  ignored.
- Until the folder has a `*.yaml` file, Insights uses the shipped template
  (`packages/core/templates/rules/default.yaml`). As soon as it has one, the template is not
  used at all. To start from the template, copy it into the folder as
  `default.yaml`. The first time you save in the app, Insights does this copy for
  you.
- On a server in Docker, the files must be readable by the user in the
  container (user ID 1000), and writable if you want to save from the app.
- Insights reads the files again each time it builds the dashboard and notices a
  change in the text. You need no restart. Click the refresh button in the top
  bar to see the change.

What Insights does with a file that has a problem:

| Problem | What happens |
|---|---|
| The YAML cannot be read, or a key has the wrong kind of value | The file is ignored. In edit mode, the edit bar says `<file> could not be read and is ignored: <reason>` and has the button **Edit YAML**, which opens the file so you can fix it. |
| Two files list the same project in `project_ids`, or one file lists a project twice | The whole file that comes later in the alphabet (or has the repeated project) is ignored. In edit mode, the edit bar names the project and both files. |
| Two files have an empty `project_ids` | Only the first by file name is the default rule set. The other has no effect, and in edit mode the edit bar says so. |
| A regex that Insights cannot translate | The file loads. Only that pattern never matches. |
| A stage `type` that is not `active`, `waiting` or `completed`, or an empty matcher | The file loads. The app refuses to save such a file until you fix it. |
| `required_labels` or `required_fields` without a `type` category | The file loads, but its projects cannot be processed. They are missing from the dashboard, and a banner says why. |

The reasons are listed in [Rules YAML
reference](../reference/rules-yaml.md#messages). To fix a file that cannot be read
without leaving Insights, click **Edit YAML** in the edit bar next to its line, change
the text and click **Save YAML**.

If every file in the folder is ignored, the shipped template does not come back.
All projects then have no rules, and every issue shows `Unset` and `Backlog`.

Edits on disk make no copy in the history. Keep your own copy before you change
a file by hand, or use **Export YAML** first.

## Earlier versions

Every time you save in the app, Insights first copies the old file into the folder
`.history`, next to the rules. The copy is named
`<rule set>-<date and time>.yaml`. Insights keeps the 20 newest copies per rule
set. Saving in a form, saving YAML, importing over an existing rule set and
deleting a rule set all make a copy.

To go back:

1. Click **More**, then **Earlier versions**. The window is titled **Earlier
   Versions**.
2. Find the entry. It reads `Version used until <date and time>`. An entry that
   reads `Version shipped with Insights for GitLab` is the template. A saved
   copy that is the same as the template is not listed, because the template
   entry already stands for it. This happens after your first save: Insights copies
   the template into your rules folder and keeps that copy as the first version.
3. Click **Load into editor**.
4. Look at the effect. The version is loaded as an unsaved change. The team name
   and the projects stay as they are now. All the rest, colours included, comes
   from the version.
5. Click **Save & apply** to make it current, or **Discard** to drop it.

The list says `No earlier versions yet. A version is kept every time you save.`
until you have saved once. Loading a version fills the form, so the comments of
that file do not come back.

## Share rules

To move a rule set to another server or profile, export and import it. See [Share
rules between instances](share-rules.md).

## Related pages

- [Rules YAML reference](../reference/rules-yaml.md)
- [Match titles and use regex](match-titles-and-regex.md#write-patterns-in-yaml)
- [Data locations](../reference/data-locations.md)
