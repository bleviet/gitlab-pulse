/** The transport-neutral part of MCP's Streamable HTTP POST (JSON response mode). */

import type { McpHandler } from "./handler.js";
import { SUPPORTED_PROTOCOL_VERSIONS } from "./handler.js";
import { INVALID_REQUEST, PARSE_ERROR, jsonRpcError } from "./jsonrpc.js";
import type { JsonRpcResponse } from "./jsonrpc.js";

/** `status` 202 has no body; 200 and 400 carry a JSON-RPC response. */
export interface McpHttpReply {
  status: 200 | 202 | 400;
  body: JsonRpcResponse | null;
}

/**
 * Decodes a POST body, runs it through `handler`, and picks the HTTP status.
 * `protocolVersion` is the `MCP-Protocol-Version` header: absent is accepted,
 * an unsupported value is a 400.
 */
export async function handleMcpPost(
  handler: McpHandler,
  text: string,
  protocolVersion?: string,
): Promise<McpHttpReply> {
  if (protocolVersion !== undefined && !SUPPORTED_PROTOCOL_VERSIONS.includes(protocolVersion)) {
    return { status: 400, body: jsonRpcError(null, INVALID_REQUEST, `Unsupported MCP-Protocol-Version: ${protocolVersion}.`) };
  }
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return { status: 400, body: jsonRpcError(null, PARSE_ERROR, "The body is not valid JSON.") };
  }
  const response = await handler.handle(message);
  return response === null ? { status: 202, body: null } : { status: 200, body: response };
}
