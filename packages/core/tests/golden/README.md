# Golden fixtures

The JSON files under this directory are frozen expectations for the rule
engine, the dashboard payload builder, the rule preview, and the rule store.
They were generated once from the Python implementation (the collector,
processor, and FastAPI dashboard that GitLab Pulse (now Insights for GitLab) used before the TypeScript
rewrite) on small synthetic datasets with a frozen clock, and committed. The
Python implementation and its generator scripts have been removed from the
repository, so the fixtures are not regenerated.

| Directory or file | Used by | Holds |
|---|---|---|
| `fixtures/*.json` | `parity.test.ts` | `processIssues` rows per scenario |
| `regex_cases.json` | `../rules/regex.test.ts` | Python `re.search` results for `regex:` patterns |
| `rule_dumps.json` | `../rules/loader.test.ts` | Rule file loading and dumping cases |
| `dashboard/fixtures/*.json` | `dashboard/parity.test.ts` | `DashboardPayload` per scenario |
| `preview/fixtures/*.json` | `../rules/preview.test.ts` | `ImpactSummary` per scenario |
| `preview/*_cases.json`, `store_compat.json` | `../rules/store.test.ts` | Rule store dump, validation, and parse results, and rule directories as the Python store left them |

Add a new scenario by writing the expected output by hand or from the
TypeScript implementation after reviewing it. Change an existing fixture only
when the intended behavior changes.
