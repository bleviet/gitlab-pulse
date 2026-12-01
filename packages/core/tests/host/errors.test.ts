import { describe, expect, it } from "vitest";

import {
  GitLabApiError,
  GitLabRejectionError,
  IssueChangedError,
  IssueFieldConflictError,
} from "../../src/gitlab/client.js";
import { HostError, INSUFFICIENT_SCOPE_MESSAGE, mapGitLabError, mapStoreError, problemsError } from "../../src/host/errors.js";
import { bodyToRule, duplicateClassificationProblems, ruleSetBody, ruleToBody } from "../../src/host/ruleBody.js";
import type { RuleSetBody } from "../../src/host/ruleBody.js";
import { defaultRule } from "../../src/rules/loader.js";
import {
  InvalidRuleSetNameError,
  RevisionConflictError,
  RuleSetNotFoundError,
  RuleYamlParseError,
} from "../../src/rules/store.js";

describe("error mapping", () => {
  it("maps rule store errors to the statuses and messages of the rule endpoints", () => {
    expect(mapStoreError(new InvalidRuleSetNameError("bad"))).toMatchObject({ status: 422, message: "bad" });
    expect(mapStoreError(new RuleSetNotFoundError("gone"))).toMatchObject({ status: 404, message: "gone" });
    expect(mapStoreError(new RuleYamlParseError("yaml"))).toMatchObject({ status: 422, message: "yaml" });
    expect(mapStoreError(new RevisionConflictError("x"))).toMatchObject({
      status: 409,
      message: "These rules were changed by someone else. Reload to see the latest version.",
    });
    const other = new Error("boom");
    expect(mapStoreError(other)).toBe(other);
  });

  it("maps GitLab statuses to the pass-through messages and 502 otherwise", () => {
    expect(mapGitLabError(new GitLabApiError(401, "x"))).toMatchObject({
      status: 401,
      message: "GitLab rejected the access token.",
    });
    expect(mapGitLabError(new GitLabApiError(403, "x"))).toMatchObject({ status: 403 });
    expect(mapGitLabError(new GitLabApiError(404, "x"))).toMatchObject({ status: 404 });
    expect(mapGitLabError(new GitLabApiError(500, "x"))).toMatchObject({
      status: 502,
      message: "GitLab request failed.",
    });
    expect(mapGitLabError(new IssueChangedError())).toMatchObject({
      status: 409,
      message: "This issue was changed in GitLab since you opened it. Reload to see the latest version.",
    });
    expect(mapGitLabError(new GitLabRejectionError("Cycle."))).toMatchObject({ status: 422, message: "Cycle." });
    expect(mapGitLabError(new IssueFieldConflictError({ field: "weight", current: 5 }))).toMatchObject({
      status: 409,
      message: "This field was changed in GitLab since you opened it.",
      conflict: { field: "weight", current: 5 },
    });
    const other = new Error("boom");
    expect(mapGitLabError(other)).toBe(other);
  });

  it("explains a token that can only read, and keeps the generic 403 otherwise", () => {
    expect(mapGitLabError(new GitLabApiError(403, "insufficient_scope"))).toMatchObject({
      status: 403,
      message: INSUFFICIENT_SCOPE_MESSAGE,
    });
    expect(mapGitLabError(new GitLabApiError(403, "Forbidden"))).toMatchObject({
      status: 403,
      message: "GitLab denied this action for your account.",
    });
  });

  it("summarizes problems like _problems_error", () => {
    const one = problemsError([{ path: "team", message: "bad" }]);
    expect(one).toBeInstanceOf(HostError);
    expect(one).toMatchObject({ status: 422, message: "1 problem needs fixing before these rules can be saved." });
    expect(problemsError([{ path: "a", message: "x" }, { path: "b", message: "y" }]).message).toBe(
      "2 problems need fixing before these rules can be saved.",
    );
  });
});

describe("rule body", () => {
  it("round-trips a rule through the wire shape", () => {
    const body = ruleToBody(defaultRule());
    expect(ruleToBody(bodyToRule(body))).toEqual(body);
  });

  it("parses a valid body, applying defaults, and rejects wrong types", () => {
    const issues: Parameters<typeof ruleSetBody>[2] = [];
    const parsed = ruleSetBody(
      { contexts: { rules: [] }, workflow: { stages: [] }, validation: {} },
      ["rule"],
      issues,
    );
    expect(issues).toEqual([]);
    expect(parsed).toMatchObject({ team: "default", project_ids: [], validation: { stale_threshold_days: 30 } });

    const bad: Parameters<typeof ruleSetBody>[2] = [];
    expect(ruleSetBody({ team: 5 }, ["rule"], bad)).toBeUndefined();
    expect(bad.length).toBeGreaterThan(0);
  });

  it("reports repeated category and value names", () => {
    const body: RuleSetBody = {
      ...ruleToBody(defaultRule()),
      classification: [
        { name: "type", values: [{ name: "Bug", labels: [], title: [] }, { name: "Bug", labels: [], title: [] }] },
        { name: "type", values: [] },
      ],
    };
    expect(duplicateClassificationProblems(body).map((p) => p.path)).toEqual([
      "classification.type.1.name",
      "classification.type.name",
    ]);
  });
});
