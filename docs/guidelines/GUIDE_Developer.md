# **Developer Guidelines: Insights for GitLab**

Version: 2.0  
Scope: Coding standards, design patterns, and architectural principles for maintainable implementation. The binding rules are in `AGENTS.md`; this guide gives the reasons and longer examples.

## **1. Core Philosophy**

### **1.1. The "Pit of Success"**

Our architecture is designed so that doing the *right* thing is easier than doing the *wrong* thing.

* **Wrong:** Casting an untrusted request body to a type and hoping the fields are there.
* **Right:** Passing it through a parser in `packages/core/src/host/parse.ts`, which returns a typed value or a validation error with a field path.

### **1.2. The Layered Boundary Rule**

Dependencies point **inwards** (or downwards).

* **Layer 3 (UI, server)** depends on **Layer 2 (rule engine and dashboard payload)** output.
* **Layer 2 (Logic)** depends on **Layer 1 (stored issues)** data.
* **Layer 1 (sync and store)** depends on the GitLab API and SQLite only.
* **Strict Rule:** Layer 1 must *never* import business logic from Layer 2. The sync should not know what a "Stale Bug" is.

In the workspaces: `packages/core` imports nothing from `packages/ui` or `apps/*`, `packages/ui` does not import `packages/core`, and the apps are thin shells around core.

## **2. TypeScript Implementation Standards**

### **2.1. Type Safety (`strict`)**

We use **strict typing** (`strict` and `noUncheckedIndexedAccess` from `tsconfig.base.json`). `any` is forbidden; use `unknown` and narrow at boundaries.

* **Why:** Type errors in data pipelines usually manifest as silent data corruption, which is expensive to fix. An untrusted value (a JSON body, a GitLab response, a rule file) enters as `unknown` and becomes a typed value only after a check.
* **Standard:**

  ```ts
  // BAD
  function process(data: any) { ... }

  // GOOD
  function processIssues(issues: readonly RawIssue[], rule: DomainRule, now: Date): ProcessResult { ... }
  ```

### **2.2. Parsing and validation of input**

Anything that crosses a trust boundary is parsed explicitly.

* **Request bodies and bridge arguments:** `packages/core/src/host/parse.ts` and `checks.ts` return a typed value or a `HostError`/validation problem list. Values are not coerced: a string where an integer is expected is rejected.
* **Rule files:** `loadRules()` validates YAML field by field and returns problems per file instead of throwing, so a malformed file skips that team only.
* **Immutability:** Prefer `readonly` types and `as const` for configuration to prevent runtime side effects.

### **2.3. Loops over typed rows**

Rows are typed objects, not data frames. Plain loops and array methods are the idiom; there is no vectorization rule.

* **Rule:** Do the work once per issue. Do not scan the full issue list inside a per-issue loop; build a `Map` first.
* **Pattern:**

  ```ts
  // BAD (O(n^2))
  for (const issue of issues) {
    const parent = issues.find((p) => p.project_id === issue.project_id && p.iid === issue.parent_id);
  }

  // GOOD (O(n))
  const byKey = new Map(issues.map((i) => [`${i.project_id}:${i.iid}`, i]));
  for (const issue of issues) {
    const parent = byKey.get(`${issue.project_id}:${issue.parent_id}`);
  }
  ```

## **3. Design Patterns in Use**

### **3.1. Adapters (host seam)**

`packages/core` reaches its environment only through `HttpFetcher`, `SqlDriver`, `SecretStore`, and `RuleFileStore` (`src/adapters.ts`).

* **Context:** `InsightsEngine` and `SmartSyncEngine` take the adapters as constructor arguments.
* **Implementations:** `NodeSqliteDriver` and `NodeRuleFileStore` for the server and VS Code, Rust-backed drivers for the desktop app, in-memory fakes for tests.
* **Usage:** The same engine code runs on every host, and one conformance suite (`tests/driverConformance.ts`) checks every `SqlDriver`.

### **3.2. Pipeline of pure steps (Layer 2)**

Used for **enrichment and validation**.

* **Problem:** We have stored issues and a rule set, and need classified rows plus quality hints.
* **Implementation:** `processIssues()` runs pure steps in a fixed order (metrics, classification, stage, context explosion, validation). Each step takes rows and the rule and returns new rows; `now` is passed in, never read from the clock. This keeps the pipeline testable with fixture issues and lets the dry-run preview call the same code.

### **3.3. Caching & Payload Preparation (Layer 3)**

Used for **dashboard loading** in `InsightsEngine` (`packages/core/src/engine.ts`).

* **Implementation:** `InsightsEngine.getDashboard()` caches the built `DashboardPayload` in memory. Every call compares the active rule source and rule file contents plus SQLite's `PRAGMA data_version` with the cached build, and rebuilds when any changed. The engine invalidates the cache itself after its own writes. The build collapses multi-context rows into unique issues and resolves YAML palettes once per change.

## **4. Extensibility & OCP (Open/Closed Principle)**

**Goal:** Add new functionality without modifying existing code.

### **4.1. Adding New Metrics**

Do not add ad-hoc fields to `RawIssue`.

* **Mechanism:** Add a new **enricher function** in `packages/core/src/rules/enricher.ts` and call it from `processIssues()`.
* **Example:** To add "Time in Review", create `enrichReviewTime(rows, now)` and register it in the pipeline; expose the field through the dashboard payload types.

### **4.2. Adding New Teams**

Do not change engine code.

* **Mechanism:** Create a new rule set from the dashboard (**More -> New team rule set**) or add a `team_x.yaml` to the rules directory.
* **Logic:** `loadRules()` discovers the new file. The system is "open for extension" (new YAMLs) but "closed for modification" (core loader logic).

## **5. DRY (Don't Repeat Yourself)**

### **5.1. Shared Schemas**

* **Problem:** The sync writes issue rows, the rule engine and the dashboard read them.
* **Solution:** Define the types **once** in `packages/core/src/types.ts` (rows), `src/db/schema.ts` (SQLite schema), and `src/dashboard/types.ts` (payload). The store, the engine, and the apps import these definitions; the UI declares the payload shape it consumes in `packages/ui/src/lib/types.ts` and the contract suite pins it.

### **5.2. Date Handling**

* **Rule:** Dates are hard. Use the shared helpers (`parseUtcMs` in `src/rules/enricher.ts`, `isoUtc` in `src/dashboard/utils.ts`) instead of ad-hoc string slicing or `new Date(string)` on unvalidated input. Consistency in timezone handling (always UTC) is critical.

## **6. Testing Strategy**

### **6.1. Unit Tests (Logic)**

* Focus on **Layer 2 validators**.
* **Pattern:** Create "fixture issues" (e.g., a perfect bug, a buggy bug) and assert that the validator classifies them correctly.
* The golden fixtures in `packages/core/tests/golden/` pin behavior that was carried over from the earlier Python implementation. They are frozen; see the README there.

### **6.2. Integration Tests (Seeder and contract suite)**

* Use `npm run seed` (or `npm run data`) to fill `data/insights.db` with synthetic issues.
* **Requirement:** When you change an API response, run `npm run test:contract`. When you change the dashboard build, seed 10k issues (`npm run seed -- --count 10000 --inject-errors`) and verify that the dashboard loads in under 2 seconds.

## **7. Error Handling & Resilience**

### **7.1. Fail Gracefully**

* **Layer 1:** If one project fails to sync (e.g., 403 Forbidden), record `last_error` for it and **continue** to the next project. Do not fail the whole run.
* **Layer 2:** If a rule file is malformed, skip that specific team and report a problem. The rest of the dashboard must remain operational.

### **7.2. Atomic Operations**

* **File I/O:** Always write to a temporary file and rename it to the final destination (`RuleFileStore.write` does this). This prevents corrupt rule files if the process is killed mid-write.
* **Database:** Commit a page of issues and the project cursor in one transaction, so an interrupted sync resumes from the last committed page.

## **8. Coding Style & Consistency**

### **8.1. Match Existing Style**

* **Rule:** When modifying existing files, always mimic the coding style of the surrounding code.
* **Why:** Consistent codebases are easier to read and maintain. If the file uses a naming convention or an error-handling pattern, adopt it.
* **Review:** Changes that introduce inconsistent styling will be rejected.

## **9. Layer 3 Configuration & Theming (Node server + React/TypeScript)**

### **9.1. Network Access (Local Development)**

By default, `npm run start:server` binds to `127.0.0.1:8501`. When exposing the server on a local network interface during development, set `HOST`, and set `ADMIN_PASSWORD` to a secret value (the server refuses to start with the default password on a non-loopback address):

```bash
HOST=0.0.0.0 PORT=8501 ADMIN_PASSWORD=choose-a-secret npm run start:server
```

For hot-reload development, run `npm run dev:server` on `:8501` alongside `npm run dev:ui` on `:5173` (which proxies `/api/*` to `http://127.0.0.1:8501`). Put TLS termination and access controls in a reverse proxy (nginx, Caddy, Traefik) for shared deployments.

### **9.2. CSS Tokens & Semantic Colors (Required)**

UI chrome and data colors follow the `brand-guidelines` and `frontend-design` skills:

* **UI Chrome Tokens:** Declared in `packages/ui/src/styles/tokens.css` under `:root` (dark default), `[data-theme="light"]`, and per-user `[data-color-theme="<id>"]` overrides paired with `packages/ui/src/lib/uiThemes.ts`. Do not hardcode hex values for backgrounds, text, borders, or surfaces inside components.
* **Semantic Data Palettes:** Defined in `packages/core/src/dashboard/palettes.ts` (the light and dark semantic maps), merged with `colors.light` / `colors.dark` overrides from the team rule YAML, and resolved on the client via `packages/ui/src/lib/colors.ts` (with per-user overlays when a non-default personal theme is active).
* **Self-Hosted Fonts:** `Manrope`, `Space Grotesk`, and `Space Mono` are stored in `packages/ui/public/static/` and loaded via `packages/ui/src/styles/fonts.css` with zero external requests.

### **9.3. Timezone-Aware Date Arithmetic**

Compare and subtract timestamps as epoch milliseconds from a UTC parse, never from local-time strings:

```ts
// BAD - a string without an offset is parsed as local time
const remaining = Math.floor((new Date(dueDate).getTime() - Date.now()) / 86_400_000);

// GOOD - parseUtcMs treats a value without an offset as UTC
const remaining = Math.floor((parseUtcMs(dueDate) - now.getTime()) / 86_400_000);
```

**Why:** Different GitLab instances return dates in different formats:
- **Self-hosted GitLab**: Often returns offset-aware dates (UTC)
- **GitLab.com**: May return dates without an offset

Always normalize dates to UTC before performing arithmetic to handle both cases.
