import { existsSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeHarness } from "./harness.js";
import type { Harness } from "./harness.js";

let h: Harness;
beforeEach(async () => {
  h = await makeHarness({ defaultUserToken: "default-pat" });
});
afterEach(() => h.cleanup());

const RULE = {
  project_ids: [],
  team: "x",
  classification: [],
  contexts: { rules: [], require_assignment: false },
  workflow: { stages: [] },
  validation: { required_labels: {}, required_fields: {}, stale_threshold_days: 30, max_cycle_time_days: 90 },
  colors: {},
};

interface Case {
  name: string;
  method: string;
  path: string;
  body: unknown;
  admin: boolean;
}

const CASES: Case[] = [
  { name: "login", method: "POST", path: "/api/admin/login", body: { password: "s3cret" }, admin: false },
  { name: "note", method: "POST", path: "/api/gitlab/projects/1/issues/1/notes", body: { body: "hi" }, admin: false },
  { name: "labels", method: "PUT", path: "/api/gitlab/projects/1/issues/1/labels", body: { add: ["a"] }, admin: false },
  { name: "rule save", method: "PUT", path: "/api/admin/rules/default", body: { revision: "x", rule: RULE }, admin: true },
  { name: "rule create", method: "POST", path: "/api/admin/rules", body: { rule: RULE }, admin: true },
  { name: "rule text", method: "PUT", path: "/api/admin/rules/default/text", body: { revision: "x", text: "team: x\n" }, admin: true },
  { name: "rule import", method: "POST", path: "/api/admin/rules/new/import", body: { text: "team: x\n" }, admin: true },
  { name: "import preview", method: "POST", path: "/api/admin/rules/new/import/preview", body: { text: "team: x\n" }, admin: true },
  { name: "rule preview", method: "POST", path: "/api/admin/rules/default/preview", body: { rule: RULE }, admin: true },
];

const WRONG_TYPES = ["text/plain", "text/plain;charset=UTF-8", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "application/jsonp", "text/json"];

describe("request body content type", () => {
  for (const c of CASES) {
    it.each(WRONG_TYPES)(`${c.name}: ${c.method} with %s is not parsed as JSON`, async (contentType) => {
      const cookie = c.admin ? await h.login() : undefined;
      const raw = JSON.stringify(c.body);
      const res = await h.request(c.path, { method: c.method, headers: { "Content-Type": contentType }, body: raw, cookie });
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({
        detail: [
          {
            type: "model_attributes_type",
            loc: ["body"],
            msg: "Input should be a valid dictionary or object to extract fields from",
            input: raw,
          },
        ],
      });
      expect(res.headers.get("Set-Cookie")).toBeNull();
      expect(h.live).toHaveLength(0);
      expect(existsSync(join(h.rulesDir, "new.yaml"))).toBe(false);
    });
  }

  it("rejects a JSON body without a Content-Type, like FastAPI's strict_content_type", async () => {
    const res = await h.app.request("/api/admin/login", { method: "POST", body: JSON.stringify({ password: "s3cret" }) });
    expect(res.status).toBe(422);
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });

  it.each(["application/json", "application/json; charset=utf-8", "Application/JSON", "application/vnd.api+json"])(
    "parses %s",
    async (contentType) => {
      const res = await h.app.request("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: JSON.stringify({ password: "s3cret" }),
      });
      expect(res.status).toBe(200);
    },
  );

  it("reports an empty body as missing whatever the content type", async () => {
    const res = await h.app.request("/api/admin/login", { method: "POST", headers: { "Content-Type": "text/plain" } });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ detail: [{ type: "missing", loc: ["body"], msg: "Field required", input: null }] });
  });

  it("reports a JSON syntax error as json_invalid", async () => {
    const res = await h.app.request("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"password": }',
    });
    expect(res.status).toBe(422);
    const detail = ((await res.json()) as { detail: { type: string; loc: [string, number] }[] }).detail[0];
    expect(detail?.type).toBe("json_invalid");
    expect(detail?.loc[0]).toBe("body");
    expect(typeof detail?.loc[1]).toBe("number");
  });

  it("sync takes no body, so a form post needs a user token (X-GitLab-Token cannot come from a form)", async () => {
    const bare = await makeHarness();
    try {
      await bare.syncProject();
      const res = await bare.request("/api/gitlab/projects/1/sync", {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "x",
      });
      expect(res.status).toBe(401);
    } finally {
      bare.cleanup();
    }
  });
});
