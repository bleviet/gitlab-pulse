/**
 * Hides Node's `ExperimentalWarning` (raised by `node:sqlite`) for the tool
 * binaries, like `node --disable-warning=ExperimentalWarning`. A bin entry
 * cannot pass node flags portably (`env -S` shebangs break npm's Windows
 * shims), so the tools import this module before anything that loads
 * `node:sqlite`; ES modules evaluate imports in order.
 */

const emit = process.emit.bind(process) as (event: string | symbol, ...args: unknown[]) => boolean;

process.emit = ((event: string | symbol, ...args: unknown[]): boolean => {
  const warning = args[0];
  if (event === "warning" && warning instanceof Error && warning.name === "ExperimentalWarning") return false;
  return emit(event, ...args);
}) as typeof process.emit;
