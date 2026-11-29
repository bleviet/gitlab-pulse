import { request as httpRequest } from "node:http";

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
  /** Parsed body, or null when the body is not JSON. */
  json: unknown;
  bytes: Buffer;
}

export interface RequestOptions {
  json?: unknown;
  body?: string | Buffer;
  headers?: Record<string, string>;
  /** Send the session cookie jar (default true). */
  cookies?: boolean;
  signal?: AbortSignal;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Minimal fetch wrapper with a cookie jar, so tests read like the browser flow. */
export class ApiClient {
  private readonly jar = new Map<string, string>();

  constructor(readonly baseUrl: string) {}

  get cookieHeader(): string {
    return [...this.jar].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  get cookieNames(): string[] {
    return [...this.jar.keys()];
  }

  /** Same server, empty cookie jar. */
  anonymous(): ApiClient {
    return new ApiClient(this.baseUrl);
  }

  async request(method: string, path: string, options: RequestOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { ...options.headers };
    if (options.json !== undefined) headers["Content-Type"] = "application/json";
    if (options.cookies !== false && this.jar.size > 0 && headers.Cookie === undefined) {
      headers.Cookie = this.cookieHeader;
    }
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
      redirect: "manual",
      signal: options.signal,
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const separator = pair?.indexOf("=") ?? -1;
      if (pair === undefined || separator < 1) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      const expired = /max-age=0|expires=thu, 01 jan 1970/i.test(line) || value === "";
      if (expired) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const text = bytes.toString("utf8");
    return { status: response.status, headers: response.headers, text, json: parseJson(text), bytes };
  }

  get(path: string, options?: RequestOptions): Promise<Reply> {
    return this.request("GET", path, options);
  }

  post(path: string, json?: unknown, options: RequestOptions = {}): Promise<Reply> {
    return this.request("POST", path, { ...options, json });
  }

  put(path: string, json?: unknown, options: RequestOptions = {}): Promise<Reply> {
    return this.request("PUT", path, { ...options, json });
  }

  delete(path: string, options?: RequestOptions): Promise<Reply> {
    return this.request("DELETE", path, options);
  }

  async login(password: string): Promise<Reply> {
    return this.post("/api/admin/login", { password });
  }
}

/**
 * Sends a request with the path exactly as given, without URL normalization
 * (`fetch` collapses `..` segments). Used for traversal and encoding probes.
 */
export function rawRequest(
  baseUrl: string,
  method: string,
  rawPath: string,
  headers: Record<string, string> = {},
): Promise<Reply> {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: url.hostname, port: url.port, method, path: rawPath, headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const bytes = Buffer.concat(chunks);
          const text = bytes.toString("utf8");
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(res.headers)) {
            if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item);
            else if (value !== undefined) responseHeaders.set(name, value);
          }
          resolve({ status: res.statusCode ?? 0, headers: responseHeaders, text, json: parseJson(text), bytes });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}
