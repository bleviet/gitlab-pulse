/**
 * Ctrl+[ acts as Escape everywhere, as in vim. The original key event is stopped
 * and an Escape keydown is dispatched on the same target, so every Escape handler
 * (drawer, editors, suggestion lists, dialogs, the keyboard map) applies unchanged.
 *
 * The physical `[` key is matched by `code` as well, so German layouts get Ctrl+Ü.
 * Alt must not be held: Windows reports AltGr as Ctrl+Alt, and AltGr+8 types `[`.
 */
export function isEscapeAlias(event: KeyboardEvent): boolean {
  return (
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.isComposing &&
    (event.key === "[" || event.code === "BracketLeft")
  );
}

/** Installs the alias in the capture phase; call it before other key listeners. Returns the uninstall. */
export function installEscapeAlias(target: Window): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!isEscapeAlias(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const origin = event.target instanceof EventTarget ? event.target : target.document;
    origin.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  };
  target.addEventListener("keydown", onKeyDown, true);
  return () => target.removeEventListener("keydown", onKeyDown, true);
}
