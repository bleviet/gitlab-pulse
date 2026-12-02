/**
 * A transport-agnostic MCP server (JSON-RPC 2.0) over `InsightsEngine`. It is
 * read-only and answers from the local data only. Hosts feed it one decoded
 * message at a time; a null result means "send nothing" (a notification).
 */

import {
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  jsonRpcError,
  jsonRpcResult,
} from "./jsonrpc.js";
import type { JsonRpcId, JsonRpcResponse } from "./jsonrpc.js";
import { ToolInputError } from "./args.js";
import { MCP_TOOLS } from "./tools.js";
import type { McpEngine } from "./tools.js";

/** Newest first. */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = ["2025-06-18", "2025-03-26"];

const SERVER_NAME = "insights-for-gitlab";
const INSTRUCTIONS =
  "Read-only access to the issues Insights for GitLab last synced. Answers reflect that sync (see synced_at), " +
  "not live GitLab, and comments are not included.";

export interface McpHandlerOptions {
  version: string;
  /** Defaults to the system clock; used for "overdue". */
  now?: () => Date;
}

export interface McpHandler {
  handle(message: unknown): Promise<JsonRpcResponse | null>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class ParamsError extends Error {}

function params(raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new ParamsError("params must be an object.");
  return raw;
}

export function createMcpHandler(engine: McpEngine, options: McpHandlerOptions): McpHandler {
  const now = options.now ?? (() => new Date());

  function initialize(raw: Record<string, unknown>): unknown {
    const requested = raw["protocolVersion"];
    if (typeof requested !== "string") throw new ParamsError("protocolVersion must be a string.");
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.find((v) => v === requested) ?? SUPPORTED_PROTOCOL_VERSIONS[0];
    return {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version: options.version },
      instructions: INSTRUCTIONS,
    };
  }

  function listTools(): unknown {
    return {
      tools: MCP_TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { readOnlyHint: true, openWorldHint: false },
      })),
    };
  }

  async function callTool(raw: Record<string, unknown>): Promise<unknown> {
    const name = raw["name"];
    if (typeof name !== "string") throw new ParamsError("name must be a string.");
    const tool = MCP_TOOLS.find((candidate) => candidate.name === name);
    if (tool === undefined) throw new ParamsError(`Unknown tool: ${name}.`);
    try {
      const result = await tool.run(raw["arguments"], { engine, now });
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      const text = error instanceof ToolInputError ? error.message : `Tool failed: ${errorText(error)}`;
      return { content: [{ type: "text", text }], isError: true };
    }
  }

  async function dispatch(method: string, raw: unknown): Promise<unknown> {
    switch (method) {
      case "initialize":
        return initialize(params(raw));
      case "ping":
        return {};
      case "tools/list":
        return listTools();
      case "tools/call":
        return callTool(params(raw));
      default:
        return undefined;
    }
  }

  return {
    async handle(message) {
      if (Array.isArray(message)) {
        return jsonRpcError(null, INVALID_REQUEST, "Batch requests are not supported.");
      }
      if (!isRecord(message)) return jsonRpcError(null, INVALID_REQUEST, "The message must be a JSON object.");
      const { id, method } = message;
      const hasId = id !== undefined;
      if (typeof method !== "string" && hasId && ("result" in message || "error" in message)) return null;
      if (message["jsonrpc"] !== "2.0" || typeof method !== "string") {
        return jsonRpcError(typeof id === "string" || typeof id === "number" ? id : null, INVALID_REQUEST, "Not a JSON-RPC 2.0 request.");
      }
      if (hasId && typeof id !== "string" && typeof id !== "number") {
        return jsonRpcError(null, INVALID_REQUEST, "id must be a string or a number.");
      }
      const requestId: JsonRpcId = hasId ? id : null;

      if (!hasId) return null;
      try {
        const result = await dispatch(method, message["params"]);
        if (result === undefined) return jsonRpcError(requestId, METHOD_NOT_FOUND, `Method not found: ${method}.`);
        return jsonRpcResult(requestId, result);
      } catch (error) {
        if (error instanceof ParamsError) return jsonRpcError(requestId, INVALID_PARAMS, error.message);
        return jsonRpcError(requestId, INTERNAL_ERROR, errorText(error));
      }
    },
  };
}
