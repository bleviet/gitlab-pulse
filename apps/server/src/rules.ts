/** Rule set viewing and editing endpoints (`app/dashboard/rules_api.py`). */

import { Hono } from "hono";

import {
  CONFLICT_PREVIEW_MESSAGE,
  ConfigurationConflictError,
  RuleSetExistsError,
  RuleSetNotFoundError,
  RuleValidationError,
  RuleVersionNotFoundError,
  defaultPalettes,
  effectiveDefaultName,
  mapStoreError as hostMapStoreError,
  parseRuleYaml,
  problemsError as hostProblemsError,
  uniqueName,
} from "@gitlab-pulse/core";
import type { DomainRule, PulseEngine, RuleSetProblem, StoredRuleSet } from "@gitlab-pulse/core";

import { sessionToken } from "./admin.js";
import type { AdminSessions } from "./admin.js";
import { HttpError, toHttpError } from "./errors.js";
import { Mutex } from "./pipeline.js";
import type { PipelineJobs } from "./pipeline.js";
import { bodyToRule, duplicateClassificationProblems, ruleSetBody, ruleToBody } from "./ruleBody.js";
import type { RuleSetBody } from "./ruleBody.js";
import { field, parseBody, requiredQuery, str } from "./validation.js";

/** Only the saved rule set's own unchanged colours are exempt; creating from the editor is the exception. */
const STRICT_COLOURS = { exemptColorsOfAnySet: false };

function toItem(stored: StoredRuleSet): { name: string; revision: string; rule: RuleSetBody } {
  return { name: stored.name, revision: stored.revision, rule: ruleToBody(stored.rule) };
}

/** `_problems_error`: the shared mapping in the server's envelope. */
function problemsError(problems: readonly RuleSetProblem[]): unknown {
  return toHttpError(hostProblemsError(problems));
}

/** Maps the store's name errors to 422 and 404, as `_check_name` does. */
function mapStoreError(error: unknown): unknown {
  return toHttpError(hostMapStoreError(error));
}

async function guarded<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw mapStoreError(error);
  }
}

export function createRulesRoutes(
  engine: PulseEngine,
  sessions: AdminSessions,
  jobs: PipelineJobs,
): Hono {
  const routes = new Hono();
  const rules = engine.rules;
  const previewLock = new Mutex();

  /** Validates a draft of an existing rule set; null rule means duplicate names. */
  async function checkDraft(
    name: string,
    body: RuleSetBody,
  ): Promise<{ rule: DomainRule | null; problems: RuleSetProblem[] }> {
    await guarded(() => rules.checkExists(name));
    const duplicates = duplicateClassificationProblems(body);
    if (duplicates.length > 0) return { rule: null, problems: duplicates };
    const rule = bodyToRule(body);
    return { rule, problems: await rules.validateDraft(name, rule, STRICT_COLOURS) };
  }

  /** Runs one preview at a time and skips it when the client already left. */
  function runPreview(signal: AbortSignal, name: string, rule: DomainRule, allowNew = false) {
    return previewLock.run(async () => {
      if (signal.aborted) return { problems: [], impact: null };
      try {
        return { problems: [], impact: await engine.previewRule(name, rule, { allowNew }) };
      } catch (error) {
        if (error instanceof ConfigurationConflictError) {
          throw new HttpError(409, CONFLICT_PREVIEW_MESSAGE);
        }
        throw mapStoreError(error);
      }
    });
  }

  async function saveResponse(stored: StoredRuleSet) {
    const job = await jobs.runProcessor();
    engine.invalidate();
    return { rule_set: toItem(stored), job };
  }

  routes.get("/api/rules", async (c) => {
    const { ruleSets, errors } = await rules.listRuleSets();
    const { light, dark } = defaultPalettes();
    return c.json({
      rule_sets: ruleSets.map(toItem),
      load_errors: errors,
      source: await rules.source(),
      default_name: effectiveDefaultName(new Map(ruleSets.map((s) => [s.name, s.rule]))),
      palette_defaults: { light, dark },
    });
  });

  routes.get("/api/rules/:name/text", async (c) => {
    const name = c.req.param("name");
    await guarded(() => rules.checkExists(name));
    return c.json(await guarded(() => rules.readText(name)));
  });

  routes.put("/api/admin/rules/:name/text", async (c) => {
    const name = c.req.param("name");
    const payload = await parseBody(c, (o, loc, issues) => {
      const revision = field(o, "revision", loc, issues, str);
      const text = field(o, "text", loc, issues, str);
      return revision === undefined || text === undefined ? undefined : { revision, text };
    });
    sessions.require(sessionToken(c));
    await guarded(() => rules.checkExists(name));
    const rule = await guarded(async () => parseRuleYaml(payload.text));
    const problems = await rules.validateDraft(name, rule, STRICT_COLOURS);
    if (problems.length > 0) throw problemsError(problems);
    const stored = await guarded(() => rules.writeText(name, payload.text, payload.revision));
    return c.json(await saveResponse(stored));
  });

  routes.post("/api/admin/rules/:name/import", async (c) => {
    const name = c.req.param("name");
    const payload = await parseBody(c, (o, loc, issues) => {
      const text = field(o, "text", loc, issues, str);
      return text === undefined ? undefined : { text };
    });
    sessions.require(sessionToken(c));
    try {
      const { stored } = await rules.importRuleSet(name, payload.text);
      return c.json(await saveResponse(stored));
    } catch (error) {
      if (error instanceof RuleValidationError) throw problemsError(error.problems);
      throw mapStoreError(error);
    }
  });

  routes.post("/api/admin/rules/:name/import/preview", async (c) => {
    const name = c.req.param("name");
    const payload = await parseBody(c, (o, loc, issues) => {
      const text = field(o, "text", loc, issues, str);
      return text === undefined ? undefined : { text };
    });
    sessions.require(sessionToken(c));
    try {
      await rules.checkExists(name);
    } catch (error) {
      if (!(error instanceof RuleSetNotFoundError)) throw mapStoreError(error);
    }
    const rule = await guarded(async () => parseRuleYaml(payload.text));
    const problems = await rules.validateDraft(name, rule, STRICT_COLOURS);
    if (problems.length > 0) throw problemsError(problems);
    return c.json(await runPreview(c.req.raw.signal, name, rule, true));
  });

  routes.put("/api/admin/rules/:name", async (c) => {
    const name = c.req.param("name");
    const payload = await parseBody(c, (o, loc, issues) => {
      const revision = field(o, "revision", loc, issues, str);
      const rule = field(o, "rule", loc, issues, ruleSetBody);
      return revision === undefined || rule === undefined ? undefined : { revision, rule };
    });
    sessions.require(sessionToken(c));
    const { rule, problems } = await checkDraft(name, payload.rule);
    if (problems.length > 0 || rule === null) throw problemsError(problems);
    const stored = await guarded(() => rules.write(name, rule, payload.revision));
    return c.json(await saveResponse(stored));
  });

  routes.post("/api/admin/rules", async (c) => {
    const payload = await parseBody(c, (o, loc, issues) => {
      const rule = field(o, "rule", loc, issues, ruleSetBody);
      return rule === undefined ? undefined : { rule };
    });
    sessions.require(sessionToken(c));
    const duplicates = duplicateClassificationProblems(payload.rule);
    if (duplicates.length > 0) throw problemsError(duplicates);
    const rule = bodyToRule(payload.rule);
    const { ruleSets, errors } = await rules.listRuleSets();
    const taken = new Set([
      ...ruleSets.map((s) => s.name),
      ...Object.keys(errors).map((file) => file.replace(/\.[^.]*$/, "")),
    ]);
    const name = uniqueName(rule.team, taken);
    const problems = await rules.validateDraft(name, rule, { exemptColorsOfAnySet: true });
    if (problems.length > 0) throw problemsError(problems);
    try {
      const stored = await rules.create(name, rule);
      return c.json(await saveResponse(stored));
    } catch (error) {
      if (error instanceof RuleSetExistsError) throw new HttpError(409, error.message);
      throw mapStoreError(error);
    }
  });

  routes.delete("/api/admin/rules/:name", async (c) => {
    const name = c.req.param("name");
    const revision = requiredQuery(c, "revision");
    sessions.require(sessionToken(c));
    await guarded(() => rules.checkExists(name));
    const stored = new Map((await rules.listRuleSets()).ruleSets.map((s) => [s.name, s.rule]));
    if (name === effectiveDefaultName(stored)) {
      throw new HttpError(
        422,
        "The rule set that applies to all other projects cannot be deleted.",
      );
    }
    if (stored.size <= 1) throw new HttpError(422, "The last rule set cannot be deleted.");
    await guarded(() => rules.delete(name, revision));
    return c.json({ job: await jobs.runProcessor() });
  });

  routes.get("/api/admin/rules/:name/versions", async (c) => {
    sessions.require(sessionToken(c));
    const name = c.req.param("name");
    await guarded(() => rules.checkExists(name));
    const versions = await guarded(() => rules.listVersions(name));
    return c.json({
      versions: versions.map((v) => ({ id: v.id, kind: v.kind, saved_at: v.savedAt })),
    });
  });

  routes.get("/api/admin/rules/:name/versions/:versionId", async (c) => {
    sessions.require(sessionToken(c));
    const name = c.req.param("name");
    await guarded(() => rules.checkExists(name));
    try {
      return c.json({ rule: ruleToBody(await rules.readVersion(name, c.req.param("versionId"))) });
    } catch (error) {
      if (error instanceof RuleVersionNotFoundError) throw new HttpError(404, error.message);
      throw new HttpError(422, "This version cannot be read.");
    }
  });

  routes.post("/api/admin/rules/:name/preview", async (c) => {
    const name = c.req.param("name");
    const payload = await parseBody(c, (o, loc, issues) => {
      const rule = field(o, "rule", loc, issues, ruleSetBody);
      return rule === undefined ? undefined : { rule };
    });
    sessions.require(sessionToken(c));
    const { rule, problems } = await checkDraft(name, payload.rule);
    if (problems.length > 0 || rule === null) {
      return c.json({
        problems: problems.map((p) => ({ path: p.path, message: p.message })),
        impact: null,
      });
    }
    return c.json(await runPreview(c.req.raw.signal, name, rule));
  });

  return routes;
}
