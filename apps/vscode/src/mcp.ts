/**
 * Offers the active profile's issues to the editor's AI features as an MCP
 * server. A Remote profile points at `<serverUrl>/mcp`. A Local profile has no
 * server of its own, so a loopback HTTP server (random port, per-activation
 * bearer secret) hands requests to the active session's core MCP handler.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import * as vscode from "vscode";

import { handleMcpPost } from "@insights-for-gitlab/core";

import type { Emitter } from "./emitter";
import { LocalSession } from "./localSession";
import type { Session } from "./session";

export const MCP_PROVIDER_ID = "insightsForGitLab.mcp";
export const MCP_LABEL = "Insights for GitLab";
const MCP_PATH = "/mcp";
const MAX_BODY_BYTES = 1024 * 1024;

/** What the provider needs from `SessionManager`. */
export interface ActiveSession {
  readonly current: Session | null;
  readonly onDidChange: Pick<Emitter<Session | null>, "on">;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  if (body === undefined) {
    res.writeHead(status, headers).end();
  } else {
    res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
  }
}

function protocolHeader(req: IncomingMessage): string | undefined {
  const value = req.headers["mcp-protocol-version"];
  return Array.isArray(value) ? value.join(",") : value;
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

class LoopbackMcpServer {
  readonly secret = randomBytes(32).toString("hex");
  private readonly server: Server;

  private constructor(private readonly source: ActiveSession) {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent) send(res, 500, { detail: "Internal Server Error" });
        else res.end();
      });
    });
  }

  static async start(source: ActiveSession): Promise<LoopbackMcpServer> {
    const instance = new LoopbackMcpServer(source);
    await new Promise<void>((resolve, reject) => {
      instance.server.once("error", reject);
      instance.server.listen(0, "127.0.0.1", resolve);
    });
    return instance;
  }

  get url(): string {
    const address = this.server.address();
    if (address === null || typeof address === "string") throw new Error("The MCP server is not listening.");
    return `http://127.0.0.1:${address.port}${MCP_PATH}`;
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private authorized(req: IncomingMessage): boolean {
    const given = req.headers.authorization ?? "";
    return timingSafeEqual(digest(given), digest(`Bearer ${this.secret}`));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorized(req)) return send(res, 401, { detail: "Unauthorized" }, { "WWW-Authenticate": "Bearer" });
    if (new URL(req.url ?? "/", "http://127.0.0.1").pathname !== MCP_PATH) return send(res, 404, { detail: "Not Found" });
    if (req.method !== "POST") return send(res, 405, undefined, { Allow: "POST" });
    const session = this.source.current;
    if (!(session instanceof LocalSession)) {
      return send(res, 503, { detail: "No Local Insights for GitLab profile is active." });
    }
    const text = await readBody(req);
    if (text === null) return send(res, 413, { detail: "The body is too large." });
    const reply = await handleMcpPost(session.mcp, text, protocolHeader(req));
    send(res, reply.status, reply.body ?? undefined);
  }
}

export class McpProvider implements vscode.McpServerDefinitionProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeMcpServerDefinitions = this.changed.event;

  private local: Promise<LoopbackMcpServer> | null = null;
  private readonly unsubscribe: () => void;

  constructor(private readonly source: ActiveSession) {
    this.unsubscribe = source.onDidChange.on(() => this.changed.fire());
  }

  async provideMcpServerDefinitions(): Promise<vscode.McpServerDefinition[]> {
    const session = this.source.current;
    if (session === null) return [];
    if (session.kind === "remote" && session.profile.serverUrl !== undefined) {
      return [new vscode.McpHttpServerDefinition(MCP_LABEL, vscode.Uri.parse(`${session.profile.serverUrl}${MCP_PATH}`))];
    }
    if (!(session instanceof LocalSession)) return [];
    this.local ??= LoopbackMcpServer.start(this.source);
    const server = await this.local;
    return [
      new vscode.McpHttpServerDefinition(MCP_LABEL, vscode.Uri.parse(server.url), {
        Authorization: `Bearer ${server.secret}`,
      }),
    ];
  }

  dispose(): void {
    this.unsubscribe();
    this.changed.dispose();
    void this.local?.then((server) => server.close()).catch(() => undefined);
  }
}
