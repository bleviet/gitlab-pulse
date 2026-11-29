# Technical Specification: Layer 2 - Domain Logic & Validation

**Status:** Implemented  
**Scope:** Current processor behavior for enrichment, context mapping, and quality output. The TypeScript port (`packages/core/src/rules/`) follows the same rules and is checked against this implementation with golden fixtures; see `TSD_Core_TypeScript.md`, sections 5 and 7.

## 1. Configuration Engine

### 1.1 Rule loading

`app/processor/rule_loader.py` loads YAML rules and resolves the correct rule set for each project. The default rule (the file with an empty `project_ids` list) acts as the global fallback. Files are read in sorted order, and files that fail to load are skipped and recorded in `RuleLoader.load_errors`. Legacy `classification.severity` and `label_mappings.severity` entries are transparently migrated into `classification.impact` on load so existing rule files keep working.

`resolve_rules_path()` picks the directory: `data/rules/` when it contains at least one `*.yaml` file, otherwise the shipped template directory `app/config/rules/`. The processor CLI, `DashboardService`, and `tools/local_data_manager.py` use it unless a path is passed explicitly.

### 1.2 Rule store

`app/processor/rule_store.py` is the write side used by the dashboard rule editor:

- `RuleStore.list_rule_sets()` returns every rule file of the active directory with a revision (SHA-256 of the file content).
- `RuleStore.write()` rejects names that are not a plain file stem, rejects a stale revision, seeds `data/rules/` from the template directory on the first write, copies the replaced file to `data/rules/.history/` (newest 20 kept per file), and writes atomically (`*.tmp` then `os.replace`). Seeding is atomic per file, not as a set: if the process is interrupted between two template files, `data/rules/` becomes active with only part of the template, and the missing files have to be copied by hand.
- `parse_rule_yaml()` and `RuleStore.write_text()` parse, validate, and atomically save raw user-edited YAML text with the same revision check, template seeding, and `.history/` archiving as `write()`, while preserving user comments and formatting.
- `RuleStore.import_text()` creates or replaces a rule set from raw YAML text that the caller has already validated, archiving a replaced file to `.history/`; it backs rule import from another instance (`POST /api/admin/rules/{name}/import`). `check_name()` validates a file stem without requiring the file to exist.
- `RuleStore.create()` writes a new rule file; its name comes from `unique_name()`, a slug of the team name made unique with a numeric suffix, so users never choose file names.
- `RuleStore.delete()` archives the file to `.history/` and removes it. The history copies of a deleted rule set stay on disk; a rule set created later under the same derived name lists them as its earlier versions, which is the way to get a deleted rule set's content back.
- The effective default is the rule set with an empty `project_ids` list whose file name sorts first, the one `RuleLoader` registers as the fallback. The store exposes its name so the API, the dry run, and the UI agree on which rule set that is when hand-edited files contain more than one.
- `RuleStore.list_versions()` and `read_version()` expose the history copies of one rule set, newest first, plus the template file of the same name as the version `template`. Version IDs are accepted only as `template` or a timestamp of the exact history format, which keeps the lookup inside the history directory.
- `dump_rule()` serialises a `DomainRule` without the deprecated keys (`label_mappings`, `title_patterns`, `contexts.method`, `contexts.patterns`) and without sorting keys, because the key order of `classification` decides which value wins and how priorities rank.
- `validate_rule_set()` returns plain-language problems with a field path for conditions the lenient `DomainRule` model accepts: empty names, duplicate stage or context names, unknown stage types, empty patterns, regular expressions that do not compile, thresholds below 1, a project claimed by two rule sets, more than one default rule set, an empty team name, and colour overrides that are not `#` plus 3 or 6 hex digits.

### 1.3 Dry run

`app/processor/preview.py` answers "what would these rules change?" without writing anything. `summarize_impact()` runs `process_issues()` (the per-project pipeline shared with `Processor.process_project`) twice on the projects a draft rule set governs: once with the rules the processor uses today and once with the draft. It returns an `ImpactSummary`:

- before/after counts of distinct issues per type, impact, priority, stage, context, and quality code, plus a `STALE` row for open stale issues
- for every pattern in the draft, how many issues it matches (`label_pattern_counts`, `title_pattern_counts`)
- the labels found on issues that no pattern of the draft matches (`unmapped_labels`, at most 100, with the full number in `unmapped_label_total`)

For a draft that lists projects, the dry run also covers projects that the saved version lists and the draft no longer does: their "after" side is computed with the rule they fall back to (the effective default, or built-in defaults when there is none), so removing a project shows up as a change. A draft with an empty `project_ids` list governs every project that has processed data and is not claimed by another rule set. If several rule files have an empty `project_ids` list, only the one whose file name sorts first is the effective default (`RuleLoader` reads files in sorted order and keeps the first); a draft of any other such file governs no project, so its preview is empty, which matches what saving it would change. Counts are per distinct issue `id`, because context explosion duplicates rows.

## 2. Enrichment Pipeline

`app/processor/main.py` currently applies the following steps per project:

1. Load `data/processed/issues_{project_id}.parquet`
2. Enrich metrics
3. Apply classification mappings
4. Rank priority by its position in the rule's classification order (`priority_rank`)
5. Assign workflow stage and stage type
6. Explode matching contexts into multiple logical rows
7. Validate issues against configured rules
8. Merge orphan-context handling into both analytics and quality outputs

## 3. Implemented Behaviors

### 3.1 Vectorized metrics

Metrics are calculated with Pandas operations rather than row-by-row loops. This includes age-style and cycle-time style metrics used by the dashboard.

### 3.2 Context explosion

If a single issue matches multiple configured contexts, Layer 2 emits one logical analytics row per matched context. This keeps Layer 3 filtering simple and explicit.

### 3.3 Orphan tasks

`validate_issues()` flags an open `TASK` whose `parent_id` does not refer to an existing issue as `ORPHAN_TASK`. `parent_id` is the parent's project-scoped IID (as stored by the collector from GraphQL), so it is resolved against the `(project_id, iid)` pairs of all issues, open and closed. It was previously compared with global issue ids, which flagged tasks whose parents existed and missed some that did not.

### 3.4 Orphan context handling

Issues that do not match any configured context are not dropped. Instead:

- they remain in `issues_valid.parquet` with empty context fields
- they also produce `MISSING_CONTEXT` rows in `data_quality.parquet`

This preserves reporting completeness while still surfacing the data quality problem.

### 3.5 Quality output lifecycle

`data_quality.parquet` is always rewritten, even when there are zero current quality hints. This clears stale quality output from earlier runs.

`issues_valid.parquet` is always rewritten as well, as an empty file when no issue is valid or when no Layer 1 issue files exist. A full sync that returns no issues deletes the project's Layer 1 file, so without this the dashboard would keep showing issues that no longer exist in GitLab.

## 4. Data Outputs

| File | Content |
| :---- | :---- |
| `data/analytics/issues_valid.parquet` | Enriched analytics dataset |
| `data/analytics/data_quality.parquet` | Validation and quality hints |

## 5. Rationale

- **Modular YAML rules:** different teams can tailor interpretation without changing processor code
- **User rules in `data/rules/`, template in `app/config/rules/`:** rules saved from the dashboard must survive a Docker image rebuild and must not modify tracked files in a git checkout. `data/` is already the mounted, gitignored volume, so user rules live there and the shipped file stays an untouched template.
- **Rule store in Layer 2, not in the dashboard:** the processor owns the rule file format (`DomainRule`), so reading, validating, and writing it sit next to the loader; the dashboard only translates between HTTP and the store.
- **Dry run through the real pipeline:** the preview calls the same `process_issues()` as a processor run instead of re-implementing matching in the browser. Python and JavaScript regular expressions differ, and a second implementation of first-match-wins, stage fallback, and context explosion would drift from the processor.
- **Restore is a read, not a write:** the store only returns an earlier version. The UI loads it as an unsaved draft and saves it through the normal path, so a restore gets the same validation, preview, history copy, and processor run as any other change, and there is no second write path to keep consistent.
- **Dual save paths (`write()` vs. `write_text()`):** structured UI edits serialize cleanly from `DomainRule` via `dump_rule()` without requiring a round-trip YAML library, while direct edits in the in-browser YAML editor save validated raw text via `write_text()` so comments and hand-tuned formatting stay intact.
- **Split analytics vs. quality output:** analytics stays usable while quality issues remain actionable
- **Context explosion in Layer 2:** avoids repeated label parsing in the UI layer
