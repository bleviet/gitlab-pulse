/**
 * The webview and the extension host share one contract: the UI package's
 * transport, bridge, and wire types. They are imported from the UI
 * source so a change to `InsightsTransport` fails the extension's type check.
 */

export { ApiError } from "../../../packages/ui/src/lib/transport";
export { handleRpcRequest } from "../../../packages/ui/src/lib/bridge";
export type {
  BinaryPayload,
  InsightsHostHandlers,
  InsightsRpcRequest,
  InsightsRpcResponse,
  InsightsTransportHandlers,
} from "../../../packages/ui/src/lib/bridge";
export type { InsightsHostEvent, InsightsTransport } from "../../../packages/ui/src/lib/transport";
export type { DiscoveredProject, Profile } from "../../../packages/ui/src/lib/host";
export type {
  AdminJobResponse,
  AdminStatusResponse,
  DashboardPayload,
  GitLabAccount,
  GitLabUser,
  IssueItem,
  RuleProblem,
  RuleSetBody,
  ThemeMode,
} from "../../../packages/ui/src/lib/types";
