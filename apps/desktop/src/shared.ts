/**
 * The UI and this host share one contract: the UI package's transport, bridge,
 * and wire types. They are imported from the UI source so a change to
 * `InsightsTransport` fails this package's type check.
 */

export { ApiError } from "../../../packages/ui/src/lib/transport";
export { BridgeRpc, VsCodeBridgeTransport, createBridgeHost, handleRpcRequest } from "../../../packages/ui/src/lib/bridge";
export type {
  InsightsHostHandlers,
  InsightsRpcRequest,
  InsightsRpcResponse,
  InsightsTransportHandlers,
} from "../../../packages/ui/src/lib/bridge";
export { setTransport } from "../../../packages/ui/src/lib/api";
export { setHost } from "../../../packages/ui/src/lib/host";
export { formatAge } from "../../../packages/ui/src/lib/freshness";
export type { InsightsHostEvent, InsightsTransport } from "../../../packages/ui/src/lib/transport";
export type { DiscoveredProject, Profile, InsightsHost } from "../../../packages/ui/src/lib/host";
export type { GitLabAccount, GitLabUser } from "../../../packages/ui/src/lib/types";
