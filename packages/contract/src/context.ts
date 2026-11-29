import { expect } from "vitest";

import { ApiClient } from "./http.js";
import type { Reply } from "./http.js";
import { MockGitLab } from "./mockGitLab.js";
import { conforms } from "./shapes.js";
import type { Shape } from "./shapes.js";
import { ServerHandle, startTarget } from "./servers.js";
import type { StartOptions, Target } from "./servers.js";

/** One server under test with its own mock GitLab and a logged-in admin session. */
export interface Ctx {
  target: Target;
  mock: MockGitLab;
  server: ServerHandle;
  /** Admin-authenticated client. */
  admin: ApiClient;
  /** A client without cookies. */
  anon: ApiClient;
}

export interface ContextOptions extends Partial<Omit<StartOptions, "gitlabUrl">> {
  /** Load the mock's data into the server (default true). */
  sync?: boolean;
}

export async function startContext(target: Target, options: ContextOptions = {}): Promise<Ctx> {
  const { sync = true, ...serverOptions } = options;
  const mock = await MockGitLab.start();
  let server: ServerHandle | null = null;
  try {
    server = await startTarget(target, { ...serverOptions, gitlabUrl: mock.url });
    const admin = new ApiClient(server.baseUrl);
    if (sync) await server.syncFromGitLab();
    await server.login(admin);
    return { target, mock, server, admin, anon: new ApiClient(server.baseUrl) };
  } catch (error) {
    await server?.stop();
    await mock.stop();
    throw error;
  }
}

export async function stopContext(ctx: Ctx | undefined): Promise<void> {
  if (!ctx) return;
  await ctx.server.stop();
  await ctx.mock.stop();
}

/** Asserts the status and, when given, that the JSON body conforms to `shape`. */
export function expectReply(reply: Reply, status: number, shape?: Shape): void {
  expect(reply.status, `status (body: ${reply.text.slice(0, 500)})`).toBe(status);
  if (shape) expect(conforms(reply.json, shape), `body shape of ${reply.text.slice(0, 300)}`).toEqual([]);
}

export function expectJson(reply: Reply): void {
  expect(reply.headers.get("content-type") ?? "").toMatch(/^application\/json/);
}

/** `{detail: <message>}` with the exact message, as FastAPI renders `HTTPException`. */
export function expectDetail(reply: Reply, status: number, message: string): void {
  expect(reply.status, reply.text.slice(0, 500)).toBe(status);
  expectJson(reply);
  expect(reply.json).toEqual({ detail: message });
}

export const asObject = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;
