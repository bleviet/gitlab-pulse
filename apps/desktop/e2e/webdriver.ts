/** A minimal W3C WebDriver client over HTTP (Node's `fetch`); no dependencies. */

const ELEMENT_KEY = "element-6066-11e4-a52e-4f735466cecf";

interface WireResponse<T> {
  value: T;
}

export class WebDriverError extends Error {
  override name = "WebDriverError";
}

export interface Waiter {
  timeoutMs?: number;
  intervalMs?: number;
  /** Shown in the timeout error. */
  description: string;
}

export async function waitFor<T>(probe: () => Promise<T | null | undefined | false>, options: Waiter): Promise<T> {
  const deadline = Date.now() + (options.timeoutMs ?? 30_000);
  let lastError: unknown;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      const cause = lastError instanceof Error ? ` (last error: ${lastError.message})` : "";
      throw new Error(`Timed out waiting for ${options.description}${cause}`);
    }
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 250));
  }
}

async function wire<T>(base: string, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  let parsed: WireResponse<T> | undefined;
  try {
    parsed = JSON.parse(text) as WireResponse<T>;
  } catch {
    // Handled below with the raw body.
  }
  if (!response.ok || parsed === undefined) {
    throw new WebDriverError(`${method} ${path} -> ${response.status}: ${text.slice(0, 500)}`);
  }
  return parsed.value;
}

export class WebDriverSession {
  private constructor(
    private readonly base: string,
    readonly id: string,
  ) {}

  static async create(driverUrl: string, capabilities: Record<string, unknown>): Promise<WebDriverSession> {
    const created = await wire<{ sessionId: string }>(driverUrl, "POST", "/session", {
      capabilities: { alwaysMatch: capabilities },
    });
    return new WebDriverSession(`${driverUrl}/session/${created.sessionId}`, created.sessionId);
  }

  /** Runs `script` as a function body; `arguments` are `args`. */
  execute<T>(script: string, args: unknown[] = []): Promise<T> {
    return wire<T>(this.base, "POST", "/execute/sync", { script, args });
  }

  /** Runs `script` as a function body; its last argument is the completion callback. */
  executeAsync<T>(script: string, args: unknown[] = []): Promise<T> {
    return wire<T>(this.base, "POST", "/execute/async", { script, args });
  }

  /** The first element matching `selector`, or null. */
  async find(selector: string): Promise<string | null> {
    const found = await wire<Record<string, string>[]>(this.base, "POST", "/elements", {
      using: "css selector",
      value: selector,
    });
    return found[0]?.[ELEMENT_KEY] ?? null;
  }

  async exists(selector: string): Promise<boolean> {
    return (await this.find(selector)) !== null;
  }

  click(element: string): Promise<null> {
    return wire(this.base, "POST", `/element/${element}/click`, {});
  }

  sendKeys(element: string, text: string): Promise<null> {
    return wire(this.base, "POST", `/element/${element}/value`, { text });
  }

  text(element: string): Promise<string> {
    return wire(this.base, "GET", `/element/${element}/text`);
  }

  property(element: string, name: string): Promise<unknown> {
    return wire(this.base, "GET", `/element/${element}/property/${name}`);
  }

  /** Types `text` into whatever has focus; unlike `sendKeys`, it needs no visible element. */
  async keys(text: string): Promise<void> {
    const actions = Array.from(text).flatMap((value) => [
      { type: "keyDown", value },
      { type: "keyUp", value },
    ]);
    await wire(this.base, "POST", "/actions", { actions: [{ type: "key", id: "keyboard", actions }] });
    await wire(this.base, "DELETE", "/actions");
  }

  refresh(): Promise<null> {
    return wire(this.base, "POST", "/refresh", {});
  }

  async quit(): Promise<void> {
    await wire(this.base, "DELETE", "").catch(() => undefined);
  }
}
