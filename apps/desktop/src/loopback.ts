/**
 * The in-process "bridge": the UI's `VsCodeBridgeTransport` posts its RPC
 * requests here instead of to a VS Code extension host, and the answers and
 * host events come back through the same message handler the transport
 * registered. Messages are structured-cloned in both directions, as
 * `postMessage` would, so the UI can never mutate an object the engine
 * caches (the dashboard payload).
 */

import { VsCodeBridgeTransport } from "./shared";
import type { InsightsHostEvent, InsightsRpcRequest, InsightsRpcResponse } from "./shared";

export class Loopback {
  readonly transport: VsCodeBridgeTransport;
  private handler: ((message: unknown) => void) | null = null;

  constructor(dispatch: (request: InsightsRpcRequest) => Promise<InsightsRpcResponse>) {
    this.transport = new VsCodeBridgeTransport(
      (request) => {
        void dispatch(structuredClone(request)).then((response) => this.deliver(response));
      },
      (handler) => {
        this.handler = handler;
        return () => {
          if (this.handler === handler) this.handler = null;
        };
      },
    );
  }

  postEvent(event: InsightsHostEvent): void {
    this.deliver({ kind: "insights-event", event });
  }

  private deliver(message: unknown): void {
    this.handler?.(structuredClone(message));
  }
}
