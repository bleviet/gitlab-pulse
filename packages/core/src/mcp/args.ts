/** Explicit parsing of tool arguments; problems become `ToolInputError`, which the handler reports as `isError`. */

export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

export class Args {
  private readonly values: Record<string, unknown>;

  /** @throws ToolInputError when `raw` is not an object or has a key outside `known` */
  constructor(raw: unknown, known: readonly string[]) {
    if (raw === undefined) {
      this.values = {};
    } else if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      this.values = Object.fromEntries(Object.entries(raw));
    } else {
      throw new ToolInputError("arguments must be an object.");
    }
    for (const key of Object.keys(this.values)) {
      if (!known.includes(key)) throw new ToolInputError(`Unknown argument "${key}". Known: ${known.join(", ") || "none"}.`);
    }
  }

  string(key: string): string | undefined {
    const value = this.values[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") throw new ToolInputError(`"${key}" must be a string.`);
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  }

  enumValue<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
    const value = this.values[key];
    if (value === undefined || value === null) return fallback;
    const match = allowed.find((candidate) => candidate === value);
    if (match === undefined) throw new ToolInputError(`"${key}" must be one of: ${allowed.join(", ")}.`);
    return match;
  }

  integer(key: string, min: number, max: number): number | undefined {
    const value = this.values[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      throw new ToolInputError(`"${key}" must be an integer from ${min} to ${max}.`);
    }
    return value;
  }

  requiredInteger(key: string): number {
    const value = this.integer(key, 1, Number.MAX_SAFE_INTEGER);
    if (value === undefined) throw new ToolInputError(`"${key}" is required.`);
    return value;
  }
}
