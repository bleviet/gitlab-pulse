# How to manage profiles

For: people who use the VS Code extension or the desktop app.

This solves: adding, switching, editing and deleting profiles. A profile is one
saved connection. It is either Local (your own token, data on your computer) or
Remote (an Insights server run by someone else). The web server variant has no
profiles.

## Open the profile list

Click the profile badge in the top bar. It shows the active profile as
`Local · <name>` or `Remote · <host>`. A panel called **Profiles** opens. It
lists every profile and has an **Add profile** button.

## Add a profile

1. Open the profile list and click **Add profile**.
2. Choose **Connect directly to GitLab** (Local) or **Connect to an Insights server**
   (Remote).
3. Fill in the fields and click **Save**. The new profile becomes the active
   one.

For a Local profile, you give a name, the GitLab URL, a read token, an optional
write token, the projects and the sync interval. Click **Validate** to check the
URL and the read token, then search and tick projects. The steps are in the [VS Code
tutorial](../tutorials/2-vscode.md#5-add-a-local-profile). For a Remote profile,
see [Connect to a remote server](connect-to-remote-server.md).

## Switch profiles

Click the name of another profile in the list. The dashboard reloads with that
profile's data. In VS Code you can also run **Insights for GitLab: Switch Profile** in
the Command Palette, which shows a list with the kind (`Local` or `Remote`)
and marks the active one.

## Edit a profile

1. Click the pencil button next to the profile (its label is `Edit <name>`).
2. Change the name, the projects or the sync interval. You cannot change a
   profile from Local to Remote or back. Add a new profile instead.
3. Click **Save**.

To replace the read token, type the new token and click **Validate** before
saving. If you leave the field empty, the saved token stays. In the edit dialog,
the project search stays disabled until you type a read token and click
**Validate**, so to change the projects you must enter the token again.

## Read token and write token

A Local profile has two token fields:

- **Read token** (`read_api` scope): used to sync and to read issues.
- **Write token (optional)** (`api` scope): used to create and edit issues. Without
  it, the read token is used for changes too.

The recommended setup is a `read_api` read token and a separate `api` write
token. Then syncing and reading never use a token that can change GitLab.

When you validate a token, Insights shows its scopes:

- A read token with the `api` scope gets the warning `This token can change
  GitLab. For a read-only setup, use a read_api token here and enter this one as
  write token.` You can still save it.
- A write token without the `api` scope is refused: `The write token needs the
  api scope.`
- If GitLab does not report the scopes (older versions, tokens that are not
  personal access tokens), Insights shows `GitLab did not report this token's
  scopes.` and accepts the token.

In the edit dialog, a saved write token is shown as saved, with **Replace** and
**Remove**. **Remove** deletes it when you save. The issue drawer shows `This token
can only read; editing needs a token with the api scope.` when the token it uses
for changes has no `api` scope.

**Warning:** if you change the GitLab URL of a Local profile, Insights deletes
that profile's stored issues and rules, because they belong to the old GitLab.
The dialog tells you this and asks you to confirm. The next sync downloads
everything again. To keep both, add a second profile instead.

## Delete a profile

1. Click the trash button next to the profile (its label is `Delete <name>`).
2. Confirm the question `Delete the profile "<name>"? Its stored data is
   removed.`

This removes the profile's database, its rules, and its tokens from the secret
storage. It cannot be undone. Export your rules first if you want to keep them.
See [Share rules between instances](share-rules.md).

## Notes

- Each profile has its own data and rules. Nothing is shared. See [Instances
  and data](../explanation/instances-and-data.md).
- Where the files are: [Data locations](../reference/data-locations.md).
- The fields of a profile: [Configuration](../reference/configuration.md).
