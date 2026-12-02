# How to create a branch from an issue

For: developers who use the VS Code extension.

This solves: making a Git branch named after an issue, with one click.

This works only in VS Code. The browser and the desktop app have no
**Create branch** button.

You need:

- A folder open in VS Code that contains a Git repository.
- The built-in Git extension turned on. It is on by default.

## Steps

1. Open an issue. Click it in the **Issues** view of the sidebar, or click its
   title in the dashboard. The issue drawer opens on the right.
2. Click **Create branch**.
3. Insights creates the branch and checks it out. The drawer shows
   `Branch <name>`.

## What the branch is called

The name is the issue number, a dash, and a shortened title in lowercase. For
example, issue 126 with the title "Showcase images & Mermaid diagrams" becomes:

```text
126-showcase-images-mermaid-diagrams
```

Accents are removed. Every run of other characters becomes one dash. The title
part is cut at 50 characters, at a word end where possible. If the title has
nothing usable, the name is just the number.

The branch starts from the commit you are on now (HEAD). It does not start from
the default branch. Switch to the branch you want first if that matters.

If the repository has more than one folder open, Insights uses the first Git
repository of the window.

## Other drawer buttons

**Copy #iid** copies the issue number with a hash, such as `#126`, to the
clipboard. **Open in GitLab** opens the issue in your browser.

## Remote workspaces

When you work over SSH, in WSL or in a dev container, the extension runs on the
remote side, next to your files and the Git extension. Create branch then works
on the remote repository. Your profiles and data also live on the remote
machine, and its Node.js must be 22.13 or later. See [Data
locations](../reference/data-locations.md). You may need to add your profile
again on the remote side.

## If it fails

| Message | What to do |
|---|---|
| `Open a folder that contains a Git repository to create a branch.` | Open a folder that holds a Git repository. |
| `The built-in Git extension is disabled.` | Turn the Git extension on in the Extensions view. |
| `The built-in Git extension is not available.` | Use an editor that includes the Git extension. |
| `Could not create branch <name>: <reason>` | Read the reason. Often the branch exists already. |
