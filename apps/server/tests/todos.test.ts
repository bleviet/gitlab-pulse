import { afterEach, describe, expect, it } from "vitest";

import { makeHarness } from "./harness.js";
import type { Harness } from "./harness.js";

const TOKEN = "X-GitLab-Token";
const NEED_TOKEN = { detail: "A personal GitLab access token is required for this action." };

let h: Harness;
afterEach(() => h.cleanup());

const todoRow = (id: number) => ({
  id,
  action_name: "assigned",
  target_type: "Issue",
  target: { id: 900 + id, iid: id, title: `Target ${id}` },
  target_url: `https://gitlab.example.com/g/p1/-/issues/${id}`,
  project: { path_with_namespace: "g/p1" },
  author: { name: "Ann" },
  body: `Body ${id}`,
  created_at: `2025-01-0${id}T00:00:00Z`,
});

async function harness(options: Parameters<typeof makeHarness>[0] = {}): Promise<void> {
  h = await makeHarness(options);
  const base = h.gitlab.override;
  h.gitlab.override = (request) => {
    if (request.path === "/api/v4/user") {
      return Response.json({ id: 5, name: "Ada", username: "ada", avatar_url: null, web_url: null });
    }
    if (request.path === "/api/v4/todos") {
      return Response.json([todoRow(1), "not an object", { id: "x" }, todoRow(2)], { headers: { "X-Total-Pages": "1" } });
    }
    if (request.path === "/api/v4/todos/9/mark_as_done") return Response.json({ id: 9, state: "done" });
    return base?.(request);
  };
}

const READS = [
  ["/api/gitlab/me", "/api/v4/user"],
  ["/api/gitlab/todos", "/api/v4/todos"],
] as const;

describe("GET /api/gitlab/me", () => {
  it("answers the user of the header token", async () => {
    await harness();
    const res = await h.request("/api/gitlab/me", { headers: { [TOKEN]: "mine" } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "Ada", username: "ada", avatar_url: null, web_url: null });
  });
});

describe("GET /api/gitlab/todos", () => {
  it("lists the pending to-dos newest first and leaves out invalid rows", async () => {
    await harness();
    const res = await h.request("/api/gitlab/todos", { headers: { [TOKEN]: "mine" } });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { id: number; title: string }[]; more: boolean };
    expect(body.items.map((t) => [t.id, t.title])).toEqual([[2, "Target 2"], [1, "Target 1"]]);
    expect(body.more).toBe(false);
  });
});

describe.each(READS)("GET %s", (route, upstream) => {
  it("reads with the header token only", async () => {
    await harness({ defaultUserToken: "default-pat", token: "server-token" });
    await h.request(route, { headers: { [TOKEN]: "mine" } });

    expect(h.gitlab.requests.map((r) => r.path)).toEqual([upstream]);
    expect(new Set(h.gitlab.requests.map((r) => r.headers.Authorization))).toEqual(new Set(["Bearer mine"]));
  });

  it("tells proxies and browsers not to keep the private answer", async () => {
    await harness();
    const res = await h.request(route, { headers: { [TOKEN]: "mine" } });
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("is 401 without a header, and never falls back to the default user token or the server token", async () => {
    await harness({ defaultUserToken: "default-pat", token: "server-token" });
    for (const headers of [undefined, { [TOKEN]: "   " }]) {
      const res = await h.request(route, { headers });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(NEED_TOKEN);
    }
    expect(h.gitlab.requests).toEqual([]);
  });

  it("passes GitLab's refusal of the token on", async () => {
    await harness();
    h.gitlab.override = () => Response.json({ message: "401 Unauthorized" }, { status: 401 });
    expect((await h.request(route, { headers: { [TOKEN]: "bad" } })).status).toBe(401);
  });
});

it("no longer serves the my-work route", async () => {
  await harness();
  expect((await h.request("/api/gitlab/my-work", { headers: { [TOKEN]: "mine" } })).status).toBe(404);
});

describe("POST /api/gitlab/todos/:id/done", () => {
  it("marks the to-do done with the header token", async () => {
    await harness();
    const res = await h.request("/api/gitlab/todos/9/done", { method: "POST", headers: { [TOKEN]: "mine" } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const sent = h.gitlab.requests.find((r) => r.path === "/api/v4/todos/9/mark_as_done");
    expect(sent?.method).toBe("POST");
    expect(sent?.headers.Authorization).toBe("Bearer mine");
  });

  it("is 401 without a header, even with a default user token configured", async () => {
    await harness({ defaultUserToken: "default-pat" });
    const res = await h.request("/api/gitlab/todos/9/done", { method: "POST" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(NEED_TOKEN);
    expect(h.gitlab.requests).toEqual([]);
  });

  it("rejects an id that is not a positive integer with 422 before any request", async () => {
    await harness();
    for (const id of ["0", "-1", "abc", "1.5"]) {
      const res = await h.request(`/api/gitlab/todos/${id}/done`, { method: "POST", headers: { [TOKEN]: "mine" } });
      expect(res.status, id).toBe(422);
    }
    expect(h.gitlab.requests).toEqual([]);
  });

  it("passes GitLab's 403 for a token without the api scope on", async () => {
    await harness();
    h.gitlab.override = () => Response.json({ message: "403 Forbidden" }, { status: 403 });
    const res = await h.request("/api/gitlab/todos/9/done", { method: "POST", headers: { [TOKEN]: "ro" } });
    expect(res.status).toBe(403);
  });
});
