/** The part of `@tauri-apps/api/core` the adapters use, so tests can supply a stand-in. */
export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * Rust commands reject with a plain string. This turns whatever a command
 * threw into an `Error` so callers get a message and a stack.
 */
export function asError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(typeof error === "string" ? error : JSON.stringify(error));
}

/** Calls `command`, rethrowing a rejected string as an `Error`. */
export async function call<T>(
  invoke: Invoke,
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  try {
    return (await invoke(command, args)) as T;
  } catch (error) {
    throw asError(error);
  }
}
