/**
 * An HTTP front for the mock GitLab. The mock implements what the collector and
 * the drawer need but not the project list the onboarding dialog searches
 * (`GET /api/v4/projects?membership=true&search=`), so this server answers that
 * one request from the mock's dataset and forwards everything else unchanged.
 */

import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { MockGitLab } from "../../../packages/contract/src/mockGitLab";

export interface GitLabFront {
  url: string;
  /** Held back from every forwarded request, to keep a sync running long enough to interrupt it. */
  delayMs: number;
  /** Requests forwarded to the mock so far. */
  forwarded: number;
  stop(): Promise<void>;
}

const HOP_BY_HOP = new Set(["host", "connection", "content-length", "content-encoding", "transfer-encoding"]);

function tokenOf(req: IncomingMessage): string | null {
  const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
  const privateToken = req.headers["private-token"];
  return bearer ?? (typeof privateToken === "string" ? privateToken : null);
}

function listProjects(mock: MockGitLab, req: IncomingMessage, url: URL, res: ServerResponse): void {
  const token = tokenOf(req);
  const username = token === null ? undefined : mock.dataset.tokens.get(token);
  if (username === undefined) {
    res.writeHead(401, { "content-type": "application/json" }).end('{"message":"401 Unauthorized"}');
    return;
  }
  const search = (url.searchParams.get("search") ?? "").toLowerCase();
  const visible = mock.dataset.projects
    .filter((p) => p.failStatus === null && (p.onlyUsers === null || p.onlyUsers.includes(username)))
    .filter((p) => search === "" || p.path.toLowerCase().includes(search) || p.name.toLowerCase().includes(search))
    .map((p) => ({ id: p.id, name: p.name, path_with_namespace: p.path }));
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(visible));
}

async function forward(
  mock: MockGitLab,
  front: GitLabFront,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  front.forwarded += 1;
  if (front.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, front.delayMs));
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (!HOP_BY_HOP.has(name) && typeof value === "string") headers[name] = value;
  }
  const method = req.method ?? "GET";
  const upstream = await fetch(`${mock.url}${req.url ?? "/"}`, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : Buffer.concat(chunks),
  });
  const out: Record<string, string> = {};
  upstream.headers.forEach((value, name) => {
    if (!HOP_BY_HOP.has(name)) out[name] = value.split(mock.url).join(front.url);
  });
  res.writeHead(upstream.status, out).end(Buffer.from(await upstream.arrayBuffer()));
}

export async function startGitLabFront(mock: MockGitLab): Promise<GitLabFront> {
  const server = createServer();
  const front: GitLabFront = {
    url: "",
    delayMs: 0,
    forwarded: 0,
    stop: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  server.on("request", (req, res) => {
    const url = new URL(req.url ?? "/", "http://front");
    const handled =
      req.method === "GET" && url.pathname === "/api/v4/projects"
        ? Promise.resolve(listProjects(mock, req, url, res))
        : forward(mock, front, req, res);
    handled.catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(502);
      res.end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  front.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return front;
}
