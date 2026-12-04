# Technical Specification: Layer 2 - Domain Logic & Validation

**Status:** Implemented  
**Scope:** Enrichment, context mapping, and quality output in `packages/core/src/rules/`. The module list and the regex translation are in `TSD_Core_TypeScript.md`, sections 5 and 7; the golden fixtures that pin the behavior are in `packages/core/tests/golden/`.

## 1. Configuration Engine

### 1.1 Rule loading

`loadRules()` (`rules/loader.ts`) loads YAML rules from `{ name, text }` pairs supplied by a `RuleFileStore` and resolves the correct rule set for each project. The default rule (the file with an empty `project_ids` list) acts as the global fallback. Files are read in sorted order. A file that fails to load is skipped and reported as a problem. A project listed by two files is reported as a `conflict` problem and only the later file is skipped. Legacy `classification.severity` and `label_mappings.severity` entries are transparently migrated into `classification.impact` on load so existing rule files keep working.

The rule source is the rules directory of the instance (`data/rules/` for the server) when it contains at least one `*.yaml` file, otherwise the shipped template directory `packages/core/templates/rules/`. `RuleStore.source()` reports which one is active.

### 1.2 Rule store

`RuleStore` (`rules/store.ts`) is the write side used by the dashboard rule editor:

- `listRuleSets()` returns every rule file of the active directory with a revision (SHA-256 of the file content).
- `write()` rejects names that are not a plain file stem, rejects a stale revision, seeds the rules directory from the template directory on the first write, copies the replaced file to `.history/` (newest 20 kept per file), and writes atomically (temp file then rename). Seeding is atomic per file, not as a set: if the process is interrupted between two template files, the rules directory becomes active with only part of the template, and the missing files have to be copied by hand.
- `parseRuleYaml()` and `writeText()` parse, validate, and atomically save raw user-edited YAML text with the same revision check, template seeding, and `.history/` archiving as `write()`, while preserving user comments and formatting.
- `importRuleSet()` creates or replaces a rule set from raw YAML text, archiving a replaced file to `.history/`; it backs rule import from another instance (`POST /api/admin/rules/{name}/import`). `exportRuleSet()` is the matching read.
- `create()` writes a new rule file; its name comes from `uniqueName()`, a slug of the team name made unique with a numeric suffix, so users never choose file names.
- `delete()` archives the file to `.history/` and removes it. The history copies of a deleted rule set stay on disk; a rule set created later under the same derived name lists them as its earlier versions, which is the way to get a deleted rule set's content back.
- The effective default is the rule set with an empty `project_ids` list whose file name sorts first, the one `loadRules()` registers as the fallback. `effectiveDefaultName()` exposes its name so the API, the dry run, and the UI agree on which rule set that is when hand-edited files contain more than one.
- `listRuleSets()` returns the valid rule sets and a mapping of file name to reason for files that did not load. It adds valid files that have no effect, taken in file name order: a file that lists a project an earlier file already has (or lists a project twice), with the message `Project <id> is claimed by both '<a>.yaml' and '<b>.yaml'. '<b>.yaml' has no effect until the conflict is resolved.`, and a second file with an empty `project_ids`, with the message `'<b>.yaml' applies to all other projects, like '<a>.yaml', which comes first. '<b>.yaml' has no effect until it lists project ids or '<a>.yaml' does.` These files stay in the rule set list. `GET /api/rules` returns both kinds as `load_errors`.
- `readText()` returns the display path, the file content and the revision of that content, so a file that cannot be parsed can still be opened and saved through `PUT /api/admin/rules/{name}/text`.
- `listVersions()` and `readVersion()` expose the history copies of one rule set, newest first, plus the template file of the same name as the version `template`. A history copy whose bytes equal the template file is left out of the list: the first save snapshots the template copy it just seeded, and the `template` entry stands for it. Version IDs are accepted only as `template` or a timestamp of the exact history format, which keeps the lookup inside the history directory.
- `dumpRule()` serialises a `DomainRule` without the deprecated keys (`label_mappings`, `title_patterns`, `contexts.method`, `contexts.patterns`) and without sorting keys, because the key order of `classification` decides which value wins and how priorities rank.
- `validateRuleSet()` returns plain-language problems with a field path for conditions the lenient `DomainRule` model accepts: empty names, duplicate stage or context names, unknown stage types, empty patterns, regular expressions that do not compile, thresholds below 1, a project claimed by two rule sets, more than one default rule set, an empty team name, and colour overrides that are not `#` plus 3 or 6 hex digits.

### 1.3 Dry run

`previewImpact()` (`rules/preview.ts`) answers "what would these rules change?" without writing anything. It runs `processIssues()` (the per-project pipeline) twice on the projects a draft rule set governs: once with the rules in use today and once with the draft. It returns an `ImpactSummary`:

- before/after counts of distinct issues per type, impact, priority, stage, context, and quality code, plus a `STALE` row for open stale issues
- for every pattern in the draft, how many issues it matches (`label_pattern_counts`, `title_pattern_counts`)
- the labels found on issues that no pattern of the draft matches (`unmapped_labels`, at most 100, with the full number in `unmapped_label_total`)

For a draft that lists projects, the dry run also covers projects that the saved version lists and the draft no longer does: their "after" side is computed with the rule they fall back to (the effective default, or built-in defaults when there is none), so removing a project shows up as a change. A draft with an empty `project_ids` list governs every project that has stored issues and is not claimed by another rule set. If several rule files have an empty `project_ids` list, only the one whose file name sorts first is the effective default; a draft of any other such file governs no project, so its preview is empty, which matches what saving it would change. Counts are per distinct issue `id`, because context explosion duplicates rows.

## 2. Enrichment Pipeline

`processIssues()` (`rules/process.ts`) applies the following steps per project:

1. Take the stored issues of the project
2. Enrich metrics
3. Apply classification mappings
4. Rank priority by its position in the rule's classification order (`priority_rank`)
5. Assign workflow stage and stage type
6. Explode matching contexts into multiple logical rows
7. Validate issues against configured rules
8. Merge orphan-context handling into both analytics and quality outputs

## 3. Implemented Behaviors

### 3.1 Metrics

Metrics (age, cycle time, days in stage, staleness) are computed once per issue from UTC timestamps, with `now` passed in by the caller. This includes the age-style and cycle-time style metrics used by the dashboard.

`days_in_stage` is set by `enrichWorkflowStage` and is 0 when the rule defines no stages. A closed issue counts from `closed_at` (`updated_at` when that is null). An open issue counts from the time it entered its current stage, which `stageEntryTime` replays from the issue's history (`IssueHistoryEvent[]`, read by the engine from `issue_history` and passed in as an optional map by issue id; the rule engine does not touch the database). The replay starts at the current labels and undoes events newest first, all events with the same `created_at` as one group (GitLab swaps a scoped label as a remove and an add at one instant, and a swap inside one stage is not a stage change). It stops at the first group after which the stage (same first-match logic as the row's stage, including Backlog) differs or that contains a `reopened` event (before it the issue was Done), and that group's time is the entry time. If nothing stops it, the entry time is the issue's `created_at`. An open issue without a usable history (not fetched yet, seeded data, or a history older than the issue) counts from `updated_at`, which can only be too low because any edit moves it.

### 3.2 Context explosion

If a single issue matches multiple configured contexts, Layer 2 emits one logical analytics row per matched context. This keeps Layer 3 filtering simple and explicit.

### 3.3 Orphan tasks

`validateIssues()` flags an open `TASK` whose `parent_id` does not refer to an existing issue as `ORPHAN_TASK`. `parent_id` is the parent's project-scoped IID (as stored by the sync from GraphQL), so it is resolved against the `(project_id, iid)` pairs of all issues, open and closed.

### 3.4 Orphan context handling

Issues that do not match any configured context are not dropped. Instead:

- they remain in the analytics rows with empty context fields
- they also produce `MISSING_CONTEXT` quality rows

This preserves reporting completeness while still surfacing the data quality problem.

### 3.5 Validation scope and messages

`validateIssues()` checks required labels, required fields, conflicting type labels and orphan tasks for open issues only; closed issues pass through those checks. The cycle time check covers every row that has a cycle time, which in practice means closed issues: a row with `cycle_time` above `validation.max_cycle_time_days` gets `EXCEEDS_CYCLE_TIME`.

`required_labels` and `required_fields` need the `issue_type` column, which only exists when the rule set has a `classification.type` category. If it is missing and the project has an open issue, `validateIssues()` throws an `Error("<setting> needs a type classification, but the rule set defines none.")`, with `<setting>` being `required_labels` or `required_fields`.

The message of each finding is the text the dashboard shows as a hint:

| Code | Message |
| :---- | :---- |
| `MISSING_LABEL` | `Missing required label: <matcher>` |
| `MISSING_FIELD` | `Missing <field> (required for <type>)` |
| `CONFLICTING_LABELS` | `Issue has conflicting type labels` |
| `ORPHAN_TASK` | `Task references non-existent parent: <parent iid>` |
| `EXCEEDS_CYCLE_TIME` | `Cycle time <n> d exceeds <limit> d` |
| `MISSING_CONTEXT` | `Issue not assigned to any context/project` |

The messages carry no issue type prefix or float formatting, because they are shown to users as they are.

### 3.6 Projects the pipeline drops

`processAllProjects()` (`dashboard/payload.ts`) wraps `processIssues()` per project. An exception becomes `The rules of team '<team>' could not be applied: <cause>`; the project is skipped (rule 9, fail per unit) and the failures are returned as `processing_errors`, a list of `{project_id, message}` sorted by project id, in `GET /api/dashboard`. The list is rebuilt on every dashboard build, so a fixed project clears its entry.

### 3.7 Output lifecycle

Nothing is persisted by Layer 2: the dashboard payload is derived from the stored issues on read, so there is no stale analytics or quality output to clear. An issue that Tier 2 deleted from the store disappears from the next payload.

## 4. Data Outputs

| Output | Content |
| :---- | :---- |
| `DashboardPayload.issues` | Enriched analytics rows, with quality signals and hint texts |
| `DashboardPayload.processing_errors` | Projects the build could not process, with the reason |

## 5. Rationale

- **Modular YAML rules:** different teams can tailor interpretation without changing engine code
- **User rules in the rules directory, template in `packages/core/templates/rules/`:** rules saved from the dashboard must survive a Docker image rebuild and must not modify tracked files in a git checkout. `data/` is already the mounted, gitignored volume, so user rules live there and the shipped file stays an untouched template.
- **Rule store in Layer 2, not in the dashboard:** the rule engine owns the rule file format (`DomainRule`), so reading, validating, and writing it sit next to the loader; the server and hosts only translate between their transport and the store.
- **Dry run through the real pipeline:** the preview calls the same `processIssues()` as a dashboard build instead of re-implementing matching in the browser. Python and JavaScript regular expressions differ, and a second implementation of first-match-wins, stage fallback, and context explosion would drift from the pipeline.
- **Restore is a read, not a write:** the store only returns an earlier version. The UI loads it as an unsaved draft and saves it through the normal path, so a restore gets the same validation, preview, history copy, and dashboard rebuild as any other change, and there is no second write path to keep consistent.
- **Dual save paths (`write()` vs. `writeText()`):** structured UI edits serialize cleanly from `DomainRule` via `dumpRule()`, while direct edits in the in-browser YAML editor save validated raw text via `writeText()` so comments and hand-tuned formatting stay intact.
- **Split analytics vs. quality output:** analytics stays usable while quality issues remain actionable
- **Context explosion in Layer 2:** avoids repeated label parsing in the UI layer
