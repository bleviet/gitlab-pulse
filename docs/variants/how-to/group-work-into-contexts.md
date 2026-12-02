# How to group work into contexts

For: people who run Insights and want to narrow the dashboard to one product area,
customer or sub-project.

This solves: creating context rules, so that the **Context** filter of the
dashboard lists your own groups.

A **context** is a group of issues, such as a product area or a customer. A
context rule says which issues belong to it, by label or by title. Unlike types,
priorities and stages, one issue can be in several contexts. So the order of
context rules does not matter, and there are no arrow buttons.

Unlock editing first. Click **Edit** in the top bar. A server and a Remote
profile ask for the admin password. A Local profile in VS Code or the desktop
app does not. See the [tutorial](../tutorials/4-make-insights-fit-your-labels.md#2-unlock-editing).

## Open the context editor

Use either of these. Both open the window **Contexts**:

- Click **Contexts** in the edit bar.
- Click the pencil button in the scope bar, the filter bar with the search
  field. Its tooltip is `Edit contexts`. It shows only while editing is
  unlocked.

## Add a context rule

1. Click **Add context**.
2. Type a name in **Context name**. Names must be unique.
3. Click the label field and add the labels that belong to this context. The
   field works as described in [Map labels to types, priorities and
   impact](map-labels-to-types-priorities-impact.md#add-a-row).
4. Optional: click **+ Match title words** and add words from the issue title.
   See [Match titles and use regex](match-titles-and-regex.md).
5. Click **Save & apply**.

An issue belongs to a context when any label matcher or any title matcher of the
rule matches it.

## What name does the context get

This is the part that surprises people.

- A **label** match gives the issue a context named like the **label**. The rule
  name is only the group name behind it. With the matcher `contains:customer::`
  in a rule called `Customers`, an issue with the label `customer::acme` gets the
  context `customer::acme`. Another issue with `customer::globex` gets
  `customer::globex`.
- A **title** match gives the issue a context named like the **rule**. In the
  rule `Database`, the title word `postgres` gives the context `Database`.

So use a broad `contains:` matcher when you want one context per label, and an
exact label or a title word when you want one context per rule.

The counts next to the rules in the editor count issues per rule name.

## Where contexts show up

- In the scope bar, the **Context** filter lists every context name. The search
  suggestions have a `Contexts` section.
- In the issue table, a column lists the contexts of each issue.

## Flag issues that belong to no context

Tick **Flag issues that belong to no context** to turn on `require_assignment`.
Issues that match no context rule stay in the dashboard and get the flag
`MISSING_CONTEXT` with the text `Issue not assigned to any context/project`.

If the box is not ticked, an issue with no context just has no context.

## The sample rules in the template

The template that ships with Insights has two sample context rules, `ProjectA`
(`contains:project::A`) and `ProjectB` (`contains:project::B`). If you do not use
labels like that, remove them with the bin icon.

## In YAML

```yaml
contexts:
  require_assignment: false
  rules:
    - name: "Customers"
      labels: ["contains:customer::"]
    - name: "Database"
      title: ["contains:sql", "contains:postgres"]
```

See the [Rules YAML reference](../reference/rules-yaml.md#contexts).

## Related pages

- [How rules shape the view](../explanation/how-rules-shape-the-view.md)
- [Set up rules per team](set-up-rules-per-team.md)
