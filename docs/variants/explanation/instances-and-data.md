# Instances and data

For: anyone who wonders why a profile does not see another profile's rules, or
why rules are copied and not shared.

This page explains the reasoning. It gives no steps. To copy rules, see [Share
rules between instances](../how-to/share-rules.md).

## What an instance is

An instance is one set of issues plus one set of rules. These are instances:

- The Insights server. It has its own database and its own rules.
- Each Local profile in VS Code or the desktop app. Each has its own database
  and its own rules.

A Remote profile is not an instance. It is a window onto the server's instance.

Instances share nothing. Not the issues, not the rules, not the token.

## Why nothing is shared

Sharing sounds helpful. Two people on one team could use the same rules. But to
keep rules in step across instances, Insights would need a way to merge two edited
versions of one rule file, to track which version each side started from, and to
handle clashes when both sides change the same line. That is a lot of machinery,
and a wrong merge would change numbers without anyone noticing.

Isolation avoids all of it. Every number on the screen comes from exactly one
rule set, in one place. If two numbers differ, you can find the reason: the two
instances use different rules.

The top bar shows a badge, such as `Local · Work` or `Remote · insights.example.com`,
so you always see which instance you are looking at. Two instances with
different rules show different counts for the same issues, on purpose.

Other things follow from this:

- **Each Local profile has its own folder.** Issue IDs and project IDs from two
  different GitLab servers can clash, and rule files can name project IDs. Separate
  folders keep them apart. Deleting a profile deletes its folder.
- **A new Local profile starts from the shipped template** (`default.yaml`), not
  from another profile.
- **Changing the GitLab address of a Local profile removes its issues and
  rules.** They belong to the old GitLab, so Insights does not keep them.
- **Everyone on one server sees the server's rules and data.** What differs per
  person is only display state in the browser: filters in the address, the
  theme, and the `#` or `%` choice.
- **Each Local profile asks GitLab on its own.** With many users, GitLab gets
  many small requests. Insights keeps each one cheap, and each profile has its own
  sync interval.

## Rules move by copy

You can still move rules. You export a rule file as YAML from one instance, and
import it into another. The import checks the file like a normal save and shows
what it would change before you confirm. If it replaces a file, the old version
goes to the history folder.

After the import, the two copies are independent. If someone edits the source
later, nothing changes in the other instance. This is a copy, not a link.

## Why this matters for admins

If your team uses a server and some people also add a Local profile for the same
projects, they have two instances. Their numbers may differ if their rules or
their token's view of GitLab differ. A token sees only what its user may see, so
a Local profile shows what you can see, and the server shows what its token can
see.

## Related pages

- [How the variants fit together](how-the-variants-fit.md)
- [Data locations](../reference/data-locations.md)
- [Manage profiles](../how-to/manage-profiles.md)
- [How rules shape the view](how-rules-shape-the-view.md)
