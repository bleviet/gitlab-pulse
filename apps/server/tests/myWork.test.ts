import { afterEach, describe, expect, it } from "vitest";

import { makeHarness } from "./harness.js";
import type { Harness } from "./harness.js";

const TOKEN = "X-GitLab-Token";
const NEED_TOKEN = { detail: "A personal GitLab access token is required for this action." };

let h: Harness;
afterEach(() => h.cleanup());

async function harness(options: Parameters<typeof makeHarness>[0] = {}): Promise<void> {
  h = await makeHarness(options);
  const base = h.gitlab.override;
  h.gitlab.override = (request) => {
    if (request.path === "/api/v4/user") {
      return Response.json({ id: 5, name: "Ada", username: "ada", avatar_url: null, web_url: null });
    }
    if (request.path === "/api/v4/issues") {
      return Response.json([
        {
          id: 11,
          iid: 1,
          project_id: 1,
          title: "Mine",
          references: { full: "g/p1#1" },
          web_url: "https://gitlab.example.com/g/p1/-/issues/1",
          due_date: null,
          updated_at: "2025-01-02T00:00:00Z",
        },
      ]);
    }
    if (request.path === "/api/v4/merge_requests") return Response.json([]);
    if (request.path === "/api/v4/todos") return Response.json([], { headers: { "X-Next-Page": "2" } });
    if (request.path === "/api/v4/todos/9/mark_as_done") return Response.json({ id: 9, state: "done" });
    return base?.(request);
  };
}

describe("GET /api/gitlab/my-work", () => {
  it("reads the lists with the header token", async () => {
    await harness();
    const res = await h.request("/api/gitlab/my-work", { headers: { [TOKEN]: "mine" } });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { username: string }; work_items: { items: { id: number }[]; more: boolean }; todos: { more: boolean } };
    expect(body.user.username).toBe("ada");
    expect(body.work_items.items.map((i) => i.id)).toEqual([11]);
    expect(body.todos.more).toBe(true);
    expect(new Set(h.gitlab.requests.map((r) => r.headers.Authorization))).toEqual(new Set(["Bearer mine"]));
  });

  it("tells proxies and browsers not to keep the private answer", async () => {
    await harness();
    const res = await h.request("/api/gitlab/my-work", { headers: { [TOKEN]: "mine" } });
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("is 401 without a header, and never falls back to the default user token or the server token", async () => {
    await harness({ defaultUserToken: "default-pat", token: "server-token" });
    for (const headers of [undefined, { [TOKEN]: "   " }]) {
      const res = await h.request("/api/gitlab/my-work", { headers });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(NEED_TOKEN);
    }
    expect(h.gitlab.requests).toEqual([]);
  });

  it("passes GitLab's refusal of the token on", async () => {
    await harness();
    h.gitlab.override = () => Response.json({ message: "401 Unauthorized" }, { status: 401 });
    expect((await h.request("/api/gitlab/my-work", { headers: { [TOKEN]: "bad" } })).status).toBe(401);
  });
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
