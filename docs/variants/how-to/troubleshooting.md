# Troubleshooting

For: anyone who uses or runs Insights and sees an error or odd data.

This solves: the problems we know about, with the message you see and what to
do. Find your message in the list.

Where to look for logs first:

- Server: the container log, for example `docker logs insights-for-gitlab`.
- VS Code: open **View**, then **Output**, and pick **Insights for GitLab** in the
  list.
- Desktop: the app writes to its console only. It has no log file. Start it from
  a terminal to see the output.

## Remote profile: "does not report an API version"

You see:

```text
https://insights.example.com does not report an API version at /api/health. Update the server to an Insights for GitLab release that does, or check the URL.
```

The address does not answer `/api/health` with an `api_version`. Check:

1. Open `<server URL>/api/health` in a browser. You should see `"api_version":"1"`.
2. Is the URL the Insights server itself, not a login page or another site? If the
   server sits behind a reverse proxy under a sub-path, the URL must include
   that path.
3. Is the server older than the TypeScript server? Those servers do not report
   an API version. Update the server to the image built from the current
   `Dockerfile`. See [Deploy, update and roll back](deploy-update-rollback.md).

Two other messages come from the same check:

```text
The Insights for GitLab server at <server URL> uses API version <n>, but this client supports version 1. Update the client or the server.
Cannot reach the Insights for GitLab server at <server URL>: <reason>
```

For the first, update the client or the server so both use version 1. For the
second, check the address, your network and any VPN.

## VS Code: Local profiles say node:sqlite is not available

You see an error like this in the dashboard, and the status bar shows
`Insights · Unavailable`:

```text
Local profiles need node:sqlite, which this editor's Node.js does not provide (Node 22.13 or later is required; VS Code 1.101 or later has it). Remote profiles still work.
```

Your editor runs the extension on a Node.js that is too old. Some editors based
on VS Code ship an older Electron. Options:

- Use VS Code 1.101 or later.
- Use a Remote profile. It does not need `node:sqlite`.
- In an SSH, WSL or dev container window, the Node.js on the remote machine
  must be 22.13 or later.

## Desktop: keychain errors on Linux

You see a message that starts with `Keychain unavailable`, `Cannot write the
keychain` or `Cannot read the keychain`, usually when you save a profile.

On Linux, the app stores the token in the Secret Service of your desktop (for
example GNOME Keyring or KDE Wallet). It must run and be unlocked. A session
without one, such as a bare SSH login or a minimal window manager, has none.
Install and start a Secret Service provider, log in again, and retry. The app
never saves the token to a file as a fallback, so the profile cannot be saved
until the keychain works.

The Windows and macOS keychain paths have not been tested on real machines yet.
If you see an error there, please report it.

## "This issue was changed in GitLab since you opened it"

You see this under the description editor:

```text
This issue was changed in GitLab since you opened it. Reload to see the latest version.
```

Someone, or something such as a bot, changed the issue after you started
editing, so Insights did not save your text. Nothing was overwritten. Copy your
draft if it is long, click **Reload** next to the message, and open the editor
again. See [Edit an issue from Insights](edit-an-issue-from-insights.md#when-someone-else-changed-the-issue).

## The panel has no Edit assignees, Edit milestone or Edit description

These buttons need a token and a server that supports editing. Connect your
token in the drawer. If the buttons stay hidden, the server is an older one
that is read-only for these fields. Update it as described in
[Deploy, update and roll back](deploy-update-rollback.md). See [Edit an issue
from Insights](edit-an-issue-from-insights.md#what-you-need).

## Saving two assignees keeps only one

`GitLab kept 1 of 2 assignees.` GitLab Free allows one assignee per issue and
saves the first. The panel shows what GitLab kept. This is the GitLab plan, not
an Insights setting.

## Data looks stale

1. Look at the freshness pill. Click it. See [Freshness indicator](../reference/freshness-indicator.md).
2. If a project shows an error in the popover, read it. A failed sync stores
   the message in the form `GitLab API error <status>: <detail>`:
   - Status `401` or `403`: the token expired, was revoked, or its user cannot
     read the project. Edit the profile and enter a new token, or change
     `GITLAB_TOKEN` on the server and restart it.
   - Status `404`: GitLab does not know the project ID, or the token cannot see
     it. Check the project ID.
   - Status `502`: Insights could not reach GitLab, or GitLab sent an answer Insights
     could not read. Check the address, your network and any VPN.

   The messages `GitLab rejected the access token.` and `Cannot reach GitLab
   at ...` are different. They appear in the drawer, or when you click
   **Validate** in the profile dialog.
3. If the pill says `Never synced` on a server, nothing has synced yet. Start a
   sync as described in [Sync and run a full check](sync-and-full-check.md), and set
   `SYNC_INTERVAL_MINUTES` for automatic syncs.
4. A Local profile without a token never syncs. Edit the profile and add one.
5. On a Remote profile, the data is only as fresh as the server's own sync.
   Ask the server admin.
6. Issues that changed in GitLab only a second ago can show up at the next
   change in the project. The check compares times to the second.

## Seeding is skipped

On a server with `SEED_LOCAL_DATA=true`, the log says one of:

```text
Skipping synthetic generation: GITLAB_TOKEN or PROJECT_IDS is configured.
Skipping synthetic generation: the database already has a project.
Skipping synthetic generation: the database already has issues.
```

This is on purpose. The server never mixes demo data into real data.

- For a demo, start without `GITLAB_TOKEN` and `PROJECT_IDS`. Do not copy
  `.env.example` to `.env`; it contains a placeholder token.
- If the database already has data, use a new data folder or volume.
- The log also skips seeding when Parquet files from an older
  deployment exist at `data/processed/issues_*.parquet`.

## The server refuses to start because of ADMIN_PASSWORD

You see:

```text
Refusing to listen on 0.0.0.0 with the default admin password. Set ADMIN_PASSWORD to a secret value, or set INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD=1 for a local evaluation.
```

The server listens beyond your own machine, and the password is `admin`, empty
or unset. Set `ADMIN_PASSWORD` to your own value, in `.env` or with
`-e ADMIN_PASSWORD=...`. Use `INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD=1` only for a
local test.

## The server cannot write to the data folder

If you mount `./data` from your computer and the container fails to create the
database, the folder is not writable by the container user (ID 1000). Run
`sudo chown 1000:1000 data`, or use a Docker named volume.

## An error says `PROJECT_IDS must be a comma-separated list of integers`

A value like `1,abc` stops the server at startup. Use only whole numbers
separated by commas.

## The Set up your view banner keeps showing or does not show

The banner reads `N of your labels aren't used by any rule yet.` and has the
buttons **Set up your view** and a dismiss button.

It **keeps showing** when there is still at least one label that no rule uses,
and Insights can suggest a row for some unused label or most open issues have no
type, no priority and no stage. Check these:

1. Click **Set up your view** and look at the lists **Other labels on your issues
   not used by any rule**. Those are the labels that count.
2. Labels on closed issues count too. An old label on a few closed issues keeps
   the banner up. Map it, or dismiss the banner.
3. Only label matchers count. A label that only appears in a title matcher is
   still unused.
   The labels `To Do`, `todo`, `to-do`, `Backlog` and `open` never count, in any
   case of letters. An issue with no stage is in `Backlog` already, so these
   labels need no stage.
4. Each issue is judged by the rule set of its own project, or by the default
   rule set. You may have saved another rule set. See [Set up rules per
   team](set-up-rules-per-team.md).
5. Click the dismiss button (its name is `Dismiss`) to hide it. Insights remembers
   this in the browser or app. The banner can come back after any change to a
   rule file, because the dismissal belongs to the exact version of the rule
   files. This includes a change you make on disk.

It **does not show** when editing is unlocked, when every label is used, when no
unused label can be suggested and most open issues already have a value, when
you dismissed it, or in the demo build of Insights. You can still change rules:
click **Edit** in the top bar.

## A label is not matched

A label that you mapped still gives `Unset`, or the wrong value.

1. **Case and spelling.** A plain matcher equals the whole label, with upper and
   lower case. `Bug` is not `bug`. Point at the chip. If it says `No issue
   matches this right now`, no issue has that label.
2. **Scoped labels.** GitLab shows `type::bug` as `type` and `bug`. The label is
   the whole text `type::bug`.
3. **A row higher up wins.** Insights stops at the first row that matches. Move
   the row you want up. A row matches by labels or by title words, so a title
   word of a higher row can win over the label of a lower row. In the shipped
   template, an issue with the label `type::feature` and the title `Fix login` is
   a `Bug`, because the `Bug` row comes first and `fix` is one of its title
   words. Remove the title word to let the label decide.
4. **Another rule set.** The issue's project may use another rule set than the
   one you edited. Open **Projects** and check which projects the rule set
   covers.
5. **Closed issues.** Closed issues are always in the stage `Done`, whatever
   their labels.
6. **YAML quotes.** In a file, `No`, `Yes`, `On`, `Off` and bare numbers are not
   text. Write `"No"`. See [Match titles and use
   regex](match-titles-and-regex.md#write-patterns-in-yaml).
7. **You did not apply the change.** Click **Save & apply**. The notice must say
   `Saved. The dashboard has been recalculated.`
8. **Old data on screen.** If you edited the file on disk, click the refresh
   button in the top bar.

## A project is missing from the dashboard

You see a banner below the top bar:

```text
1 project is missing from the dashboard. Its rules could not be applied. Fix the rules in edit mode to bring it back.
Project #12: The rules of team 'Platform' could not be applied: required_labels needs a type classification, but the rule set defines none.
```

The banner lists each missing project with its ID and the reason. The reason
names the team whose rule set could not be applied. The same text shows in the
freshness popover, on the row of that project, after `Not shown:`. See
[Freshness indicator](../reference/freshness-indicator.md#the-popover).

The project has no issues on the dashboard until the rules work again. The
issues are still stored. Nothing is lost.

The most common cause is in the message: the rule set has `required_labels` or
`required_fields`, but no `type` category in `classification`. Those two keys
name issue types, so Insights needs the types. Add a type, or remove the two keys.
See [Set the stale limit and quality
checks](set-quality-checks.md#required-fields-and-labels-per-type). Then click
**Save & apply** and look again. The banner goes away when the dashboard is
recalculated without the error.

If the message names another team than you expected, check which rule set the
project uses. See [A label is not matched](#a-label-is-not-matched), point 4.

## A rule file is ignored or two rule sets clash

While editing is unlocked, the edit bar lists every rule file that has a
problem, one line per file, with the reason. Two kinds of files appear there.

**A file that cannot be read.** The line reads:

```text
platform.yaml could not be read and is ignored: <reason>
```

The file is not valid YAML, or a key has the wrong kind of value. The reason is
the text from the parser. It is shortened after about 240 characters. The file
is not in the rule-set dropdown. Next to the line is the button **Edit YAML**.
Click it. A window titled `Fix platform.yaml` opens with the text of the file.
Fix the text and click **Save YAML**. After a good save, the file loads again
and the dashboard is recalculated. Common causes are a tab used for indentation,
a `\d` inside double quotes, and an unquoted `No` or `Yes` where text belongs.
The [Rules YAML reference](../reference/rules-yaml.md#messages) lists the
messages. The file must also end in `.yaml`. A `.yml` file is not read.

**A file that is valid but has no effect.** The line gives the reason and has no
button, because the file opens in the normal editors. There are two reasons.

```text
Project 101 is claimed by both 'ops-team.yaml' and 'zz-clash.yaml'. 'zz-clash.yaml' has no effect until the conflict is resolved.
```

Two files list the same project in `project_ids`, or one file lists the same
project twice. Files are read in file name order, and the later file is the one
that has no effect. Find the project ID and remove it from one place.

```text
'zz-second.yaml' applies to all other projects, like 'default.yaml', which comes first. 'zz-second.yaml' has no effect until it lists project ids or 'default.yaml' does.
```

Two files have an empty `project_ids` list. Only the first one by file name is
the default rule set. Give the second file project IDs, or give the first file
project IDs.

When you save a file that has no effect, the green notice becomes a warning. It
keeps the usual text and adds the reason, so you see at once that your change
does nothing yet.

```text
Two rule files claim the same project, so the effect cannot be calculated. Ask the person who maintains the rule files to fix this.
```

This message appears when you open a preview (the effect counts next to rows, or
the import preview) while two files claim the same project. Fix the conflict as
described above.

```text
Project 12 is already used by the rule set 'web'.
```

You tried to save a rule set that lists a project that another rule set has.
Remove the project in the other rule set first, or choose another project.

If all your rule files are ignored, the shipped template does not take over.
Every issue then shows `Unset` and `Backlog`. Fix the files, or move them out of
the rules folder to go back to the template.

## Saving fails

| You see | What to do |
|---|---|
| `N problems need fixing before these rules can be saved.` with a list | Fix each line. The path tells you where, for example `workflow.stages.2.type`. The edit bar shows `N problems`, and the problem text is under the row. |
| `These rules were changed by someone else. Reload to see the latest version.` | Someone saved the same rule set after you opened it. Click **Reload latest**, and make your change again. |
| `Your session has ended. Unlock editing to save.` | The admin login ran out. The unlock box opens by itself. Enter the admin password again. Your draft is still there. |
| `Your rules were saved, but recalculating the dashboard failed.` | The file is saved. Open the log lines below the notice, and see [Data looks stale](#data-looks-stale). |
| `Saved and recalculated, but the dashboard could not be refreshed. Use the refresh button in the top bar.` | Click the refresh button. |

**Save & apply** is grey when you have no changes, when there are problems, or
while it saves. **Import YAML** and **New team rule set** are grey while you
have unsaved changes. Save or discard first.

If the **Edit** button asks for a password and you do not know it: on a server
and on a Remote profile, the password is the one the server admin set with
`ADMIN_PASSWORD`. A Local profile asks for no password. See
[Configuration](../reference/configuration.md).

## A regex is rejected

You see, under a matcher in the editor:

```text
This advanced pattern is not valid: atomic groups (?>...) are not supported.
```

The text after the colon is the reason. The list of forms that work and the
forms that are rejected is in the [Rules YAML
reference](../reference/rules-yaml.md#regex-support). The most common
causes are `(?i)` in the middle of a pattern (move it to the start), `(?<name>`
instead of `(?P<name>`, and an escape such as `\p{L}` or `\h` that Python does
not know.

If you edit a file by hand and the whole file does not load with `Invalid escape
sequence \d`, you used `\d` inside double quotes. Use single quotes, or write
`\\d`.

## My colour changes do not show

1. You changed a rule set that is not the default one. Only the default rule set
   sets colours.
2. You chose another colour theme than `Bahonavi Insights` in **Appearance**. Such a
   theme puts its own colours on top for you. Switch back to see the rule
   colours.
3. You changed the colour for the light theme and look at the dark theme, or the
   other way. Each theme has its own value.
4. You did not click **Save & apply**.
5. The key does not match the name. The key is the row name in lower case, so the
   row `Urgent` uses the key `urgent`.

See [Change colours](change-colours.md).
