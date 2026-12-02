# AGENTS.md

Canonical instructions for every coding agent working in this repository
(Codex, Gemini CLI, Claude Code, Antigravity, Copilot, OpenCode, ...). Tool
entry points only point here; see [Agent configuration layout](#agent-configuration-layout).

Insights for GitLab is a local-first analytics application for GitLab issue data. A
TypeScript monorepo (npm workspaces) syncs issues from the GitLab REST/GraphQL
APIs (or a seeder generates synthetic data) into SQLite, applies YAML rules to
classify and validate them, and renders the result in a React/TypeScript
dashboard. The same code ships as a hosted Node server (Docker), a VS Code
extension, and a desktop app. An earlier Python/FastAPI implementation was
removed; `docs/architecture/ARCH_Master.md` keeps a historical note.

## Commands

Node 22 (see `.nvmrc`); run everything from the repository root.

```bash
npm ci                                               # Install every workspace's dependencies
npm test                                             # Vitest in every workspace (not the contract suite)
npm test -w @insights-for-gitlab/core                       # One workspace: core | ui | server | vscode | desktop
npm run typecheck                                    # tsc --noEmit in every workspace
npm run build                                        # Build every workspace
npm run test:contract                                # HTTP contract suite against apps/server and the mock GitLab
npm run start:server                                 # Build core + server, run apps/server on :8501 (data/insights.db)
npm run dev:server                                   # Same, with tsc --watch and node --watch
npm run dev:ui                                       # Vite dev server on :5173 (proxies /api -> :8501)
npm run build:ui                                     # Type-check + build production SPA to packages/ui/dist/
npm run seed -- --count 1000 --inject-errors         # Synthetic data into data/insights.db
npm run data                                         # Interactive data manager (list, seed, delete, reset, process)
npm run export-demo                                  # Static demo payload (after npm run build:demo -w @insights-for-gitlab/ui)
npm run build -w @insights-for-gitlab/vscode && npm run package -w @insights-for-gitlab/vscode   # .vsix in apps/vscode/
cd apps/desktop && npm run tauri dev                 # Tauri desktop app (needs Rust and OS WebView libraries)
```

The Docker `cargo` commands for the desktop app are in `docs/spec/TSD_Testing.md`.

Run `npm run typecheck` and the tests of every workspace you touched; both
must stay green.

## Architecture

`docs/architecture/ARCH_Master.md` is the reference; specs are in
`docs/spec/TSD_*.md` (`TSD_Core_TypeScript.md`, `TSD_Server_Node.md`,
`TSD_Hosts.md`, `TSD_Testing.md`).

| Path | Package | Role |
|---|---|---|
| `packages/core` | `@insights-for-gitlab/core` | Host-agnostic engine: SQLite store (`insights.db`), GitLab client, tiered sync (preflight, delta, repair sweep), rule engine, dashboard payload, `InsightsEngine`, shared host handlers, and the shipped rules template (`templates/rules/default.yaml`) |
| `packages/ui` | `@insights-for-gitlab/ui` | React/TS SPA; `InsightsTransport` (data) and `InsightsHost` (profiles) seams |
| `packages/contract` | `@insights-for-gitlab/contract` | HTTP contract suite for `apps/server`, transport conformance, and the mock GitLab |
| `apps/server` | `@insights-for-gitlab/server` | Node 22 + Hono server (`/api/dashboard`, `/api/rules`, `/api/admin/*`, `/api/gitlab/*`, SSE, PWA) and the data tools (`seed`, `data`, `export-demo`) |
| `apps/vscode` | `@insights-for-gitlab/vscode` | VS Code extension (`node:sqlite`, Local and Remote profiles) |
| `apps/desktop` | `@insights-for-gitlab/desktop` | Tauri v2 shell (Rust commands over `rusqlite`, keychain, rule files) |

An instance is one dataset plus one rule set (the server, or one Local profile);
instances share nothing and rules move between them only by export and import.
Rules are YAML files: `packages/core/templates/rules/` holds the shipped
template (`default.yaml`), and the rules directory of an instance
(`data/rules/` for the server) holds the rules saved from the dashboard rule
edit mode and takes over as soon as it contains a `*.yaml` file. `loadRules`
discovers them, `RuleStore` (`packages/core/src/rules/store.ts`) writes them,
and a rule file may restrict itself to `project_ids`.

### Architecture rules (binding)

1. **Strict TypeScript, no `any`.** `strict` and `noUncheckedIndexedAccess` come
   from `tsconfig.base.json`; use `unknown` and narrow at boundaries.
2. **Hosts are adapters.** `packages/core` talks to its environment only through
   `HttpFetcher`, `SqlDriver`, `SecretStore`, and `RuleFileStore`. Node-specific
   code lives only in `packages/core/src/drivers/` and `src/fs/`.
3. **Browser-safe core entry.** `@insights-for-gitlab/core` must not import `node:*`
   modules (a test enforces it); Node pieces are separate subpath exports
   (`@insights-for-gitlab/core/drivers/node-sqlite`, `@insights-for-gitlab/core/fs/node`).
4. **Dependencies point downward.** `core` imports nothing from `ui` or `apps/*`;
   `ui` does not import `core`; apps are thin shells with no business logic. The
   sync layer knows nothing about business rules, and the rule engine does not
   touch the database. No circular imports.
5. **One schema definition.** The row types (`RawIssue`, `RawMilestone`,
   `RawLabel`), the dashboard payload types, and the SQLite schema are defined
   once in `packages/core` and imported everywhere. Do not redefine columns or
   field names locally.
6. **Extend, don't modify.** New metrics are new enricher functions registered in
   the processing pipeline, not new fields hacked onto `RawIssue`. New teams or
   projects are new rule YAML files, not code changes in the engine.
7. **Dates are UTC.** Store and compare timestamps as UTC (GitLab.com and
   self-hosted instances differ). Use `parseUtcMs` (`packages/core/src/rules/enricher.ts`)
   and `isoUtc` (`packages/core/src/dashboard/utils.ts`), not ad-hoc string slicing.
8. **Atomic writes.** Persist files by writing a temp file and renaming it into
   place; commit a sync page and its cursor in one transaction.
9. **Fail per unit, not globally.** A failing project (for example a 403) is
   recorded in `projects.last_error` and skipped; a malformed rule file skips that
   team. Rule problems are returned per file, not thrown.
10. **Dashboard separation.** The server and core build the payload (collapse
    contexts, resolve YAML palettes and stage metadata) and expose JSON without
    UI logic. Interactive filtering, search, pagination, and SVG chart rendering
    run client-side in `packages/ui/src/`.
11. **Preserve behavior during refactors.** URL query parameters (`view`,
    `summary`, `f_*`), API response schemas (`packages/core/src/dashboard/types.ts`),
    and filter/chart interaction semantics are user-visible contracts. For risky
    refactors, add unit tests at the boundary and run `npm run test:contract`.
12. **Validate host input.** Anything from a webview or bridge goes through the
    checks in `packages/core/src/host/checks.ts` before it reaches the engine, a
    file path, or a URL; tokens live only in the host's secret store. Untrusted
    request bodies are parsed explicitly (`packages/core/src/host/parse.ts`), not
    cast.

### Theming (binding)

- UI chrome colors (backgrounds, text, borders, surfaces, fonts) belong in
  `packages/ui/src/styles/tokens.css` (`:root, [data-theme="dark"]` dark default /
  `[data-theme="light"]`, plus per-user `[data-color-theme="<id>"]` overrides
  paired with `packages/ui/src/lib/uiThemes.ts`).
- Semantic data colors (issue type, impact, priority, stage, milestone status)
  are resolved by `packages/core/src/dashboard/palettes.ts` (with YAML rule overrides) and
  consumed in `packages/ui/src/lib/colors.ts` (with optional per-user theme
  overlays when a non-default personal theme is selected). Never hardcode
  off-brand colors in components or SVG charts.
- Self-hosted fonts (`Manrope`, `Space Grotesk`, `Space Mono`) live in
  `packages/ui/public/static/` and are declared in `packages/ui/src/styles/fonts.css`.
- The palette and fonts follow the bahonavi brand; see the `brand-guidelines`
  and `frontend-design` skills before visual changes.

## Key conventions

- **Style:** `.editorconfig` governs whitespace: 2-space TypeScript, JSON, YAML,
  and web files, LF, trailing whitespace trimmed (except Markdown). Match the
  naming and idiom of the file you edit.
- **Types:** `strict: true` everywhere; type every exported function and avoid
  `any` and unchecked casts at boundaries.
- **Imports:** ES modules with `.js` extensions in relative imports; workspace
  packages by name (`@insights-for-gitlab/core`).
- **Caching:** `InsightsEngine` caches the dashboard payload and rebuilds it only
  when the rule source, rule file contents, or SQLite's `data_version` changed.
- **Regex rule patterns** (`regex:` in rule files) use Python `re.search`
  syntax and are translated to JavaScript by `packages/core/src/rules/regex.ts`.
  Constructs without a safe translation are reported as rule problems.
- **No commented-out code.** Delete it.
- **Dependencies:** add dependencies to the workspace that needs them
  (`npm install <pkg> -w <workspace>`); do not bump existing ones unless the task
  asks for it.

### Tests

One Vitest suite per workspace (`packages/*/tests/`,
`packages/ui/src/lib/__tests__/`, `apps/*/tests/`), plus the contract suite in
`packages/contract`. Validators are tested with fixture issues asserting how
they are classified. Use the seeder (`npm run seed`, `npm run data`) for
realistic local data instead of live GitLab; never commit generated `data/`
content (only `data/.gitkeep` is tracked). The golden fixtures in
`packages/core/tests/golden/` were generated once from the retired Python
implementation and are frozen expectations; see the README there.

## Working rules

- **Think first.** If a contract is ambiguous or conflicts with the
  architecture above, ask the user instead of guessing. A delegated subagent
  stops and reports back to its orchestrator instead.
- **Simplicity.** Minimum code for the task. No over-engineering, speculative
  options, single-use wrappers, unrequested features, or unnecessary defensive
  checks.
- **Surgical diffs.** Every changed line traces to the task. No reformatting,
  import reshuffles, or comment edits outside scope; remove only dead code your
  change created.
- **Root cause, with evidence.** Before fixing a bug, prove the root cause,
  write a failing reproduction test, fix the root cause (not the symptom), and
  show the test and the suite passing.
- **Verify before reporting done.** Run `npm run typecheck`, the tests of the
  touched workspaces, and `npm run test:contract` when an API response changes.
- **Version control.** Never add, commit, push, or merge automatically; let the
  developer review first. Commit messages use Conventional Commits
  (`feat`, `fix`, `docs`, `chore`, `test`, `refactor`). Never commit secrets
  (`.env`) or generated data.

## Releases

One tag releases every variant (server, VS Code extension, desktop app). The
tag is `vYYYY.NN` (for example `v2026.01`; `NN` has two digits and restarts at
`01` each year). The version in package files is `YYYY.N.0` without leading
zeros (`2026.1.0`); the Windows MSI gets `YY.N.0` (`26.1.0`) because MSI caps
the major version at 255. Never edit versions by hand: run
`node scripts/version.mjs set 2026.02`, write the release notes in
`docs/releases/v2026.02.md` (the release workflow uses them as the release
body and fails without them), then commit, tag, and push (only when the
developer asks). `node scripts/version.mjs check v2026.02` verifies the tag
against every file; `.github/workflows/release.yml` runs it first. Details:
`docs/variants/how-to/build-from-source.md`.

## Documentation

- Plain, technical, honest tone. No marketing language, buzzwords, or
  exaggerated claims; write the way an engineer explains the system to another
  engineer. No emojis in documentation.
- **Usage ("how")** goes in `README.md` and docstrings. **Architecture
  ("why")** goes in `docs/architecture/`, per-layer specs in `docs/spec/`,
  guides in `docs/guidelines/`. Planning and working docs go in `docs/`, never
  at the repo root.
- Architecture docs must state the rationale for major decisions, e.g. "We
  chose SQLite over files because a sync commits a page and its cursor in one
  transaction", not just "We use SQLite".
- Keep the README and docs in sync when behavior changes.
  `docs/guidelines/GUIDE_Developer.md` has longer examples for the conventions
  above.

## Agent configuration layout

`AGENTS.md` is the single source of instructions. Skills follow the Agent
Skills `SKILL.md` format and live once, in `.agents/skills/`. Tool-specific
files only point at these; put shared guidance here, never in them.

| Path | Purpose | Read by |
|---|---|---|
| `AGENTS.md` | Canonical instructions (this file) | Codex, Antigravity, Copilot, OpenCode, Cursor; Gemini CLI via `.gemini/settings.json`; Claude Code via `CLAUDE.md` import |
| `.agents/skills/<name>/SKILL.md` | Shared on-demand skills | Codex, Gemini CLI, Antigravity, OpenCode, Copilot; Claude Code via `.claude/skills/` symlinks |
| `.gemini/settings.json` | Points Gemini CLI at `AGENTS.md` | Gemini CLI |
| `CLAUDE.md` | Imports `AGENTS.md`, adds the Claude-only delegation workflow | Claude Code |
| `.claude/skills/<name>` | Symlinks to `.agents/skills/<name>` | Claude Code |
| `.claude/agents/` | Claude-only `coder`/`reviewer` subagents (model and tool pins; role prompts live in `.agents/skills/orchestrate/references/`) | Claude Code |

Available skills: `orchestrate` (plan -> implement -> audit),
`local-data-manager` (synthetic data workflow), `brand-guidelines` and
`frontend-design` (bahonavi visual identity for the dashboard and other UI).

Plan -> implement -> audit for non-trivial changes is the shared
`orchestrate` skill (`/orchestrate`). Tools with subagents dispatch the
`coder` and `reviewer` roles to them; tools without subagents run the phases
in sequence, with the audit as a separate read-only pass.

To add a skill, create `.agents/skills/<name>/SKILL.md` and link it for Claude
Code: `ln -s ../../.agents/skills/<name> .claude/skills/<name>`. On Windows,
clone with `git config core.symlinks true` (Developer Mode) or the links
check out as plain text files.
