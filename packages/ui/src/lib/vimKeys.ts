import { useEffect, useRef, useState } from "react";
import {
  createKeymap,
  eventToken,
  SEQUENCE_TIMEOUT_MS,
  type CommandId,
  type KeyContext,
  type Keymap,
  type PendingState,
} from "./keymap";

/** Keys typed here are text, never commands. */
const TEXT_ENTRY_SELECTOR =
  'input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [data-markdown-editor]';

/** Dialogs, menus and open suggestion lists own the keyboard while they are shown. */
const OVERLAY_SELECTOR =
  '[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden]), [role="menu"]:not([hidden]), [role="listbox"]:not([hidden])';

/** Enter and Space activate these; a command bound to them must not take the key away. */
const ACTIVATABLE_SELECTOR =
  'button, a[href], summary, input[type="checkbox"], input[type="radio"], [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"]';

const ACTIVATION_TOKENS = new Set(["Enter", "Space"]);

/** Commands that must not repeat while the key is held down: each one is a request that changes data. */
const NO_REPEAT: ReadonlySet<CommandId> = new Set(["todo.done"]);

function isTextEntry(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(TEXT_ENTRY_SELECTOR) !== null;
}

function isActivatable(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ACTIVATABLE_SELECTOR) !== null;
}

function overlayOpen(): boolean {
  for (const element of document.querySelectorAll(OVERLAY_SELECTOR)) {
    if (!element.closest("[hidden]")) return true;
  }
  return false;
}

/** `key` is the last key of the sequence, for handlers that treat arrows and Space differently. */
type CommandHandler = (id: CommandId, key: string) => boolean | void;

const handlers = new Set<CommandHandler>();

/** Runs a command on every registered handler; true when one of them acted on it. */
export function dispatchCommand(id: CommandId, key = ""): boolean {
  let handled = false;
  for (const handler of [...handlers]) {
    // A handler that throws must not stop the others or the key listener.
    try {
      if (handler(id, key) === true) handled = true;
    } catch (error) {
      console.error(error);
    }
  }
  return handled;
}

/** Registers `handler` while the component is mounted; it returns true when it acted on the command. */
export function useCommandHandler(handler: CommandHandler): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const registered: CommandHandler = (id, key) => latest.current(id, key);
    handlers.add(registered);
    return () => {
      handlers.delete(registered);
    };
  }, []);
}

interface UseVimKeysOptions {
  /** The user preference; off means no single-key binding fires. */
  enabled: boolean;
  context: KeyContext;
}

/**
 * The one window listener of the keymap. It turns key presses into commands for
 * `useCommandHandler` and returns the sequence waiting for its next key, if any.
 */
export function useVimKeys({ enabled, context }: UseVimKeysOptions): PendingState | null {
  const [pending, setPending] = useState<PendingState | null>(null);
  const keymapRef = useRef<Keymap | null>(null);
  keymapRef.current ??= createKeymap();
  const contextRef = useRef(context);
  contextRef.current = context;

  useEffect(() => {
    const keymap = keymapRef.current;
    if (!enabled || !keymap) return;
    let timer: number | undefined;

    const settle = (next: PendingState | null) => {
      window.clearTimeout(timer);
      setPending(next);
      if (next) {
        timer = window.setTimeout(() => {
          keymap.reset();
          setPending(null);
        }, SEQUENCE_TIMEOUT_MS);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const token = eventToken(event);
      if (token === null) return;
      // A key whose target left the page in this very event (a dialog that just closed) is spent.
      if (event.target instanceof Node && !event.target.isConnected) return;
      if (isTextEntry(event.target) || overlayOpen()) {
        keymap.reset();
        settle(null);
        return;
      }
      if (ACTIVATION_TOKENS.has(token) && isActivatable(event.target)) return;

      const result = keymap.feed(token, contextRef.current);
      if (result.kind === "command") {
        settle(null);
        if (event.repeat && NO_REPEAT.has(result.id)) return;
        if (dispatchCommand(result.id, result.key)) event.preventDefault();
      } else if (result.kind === "pending") {
        settle({ keys: result.keys });
      } else {
        settle(null);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.clearTimeout(timer);
      keymap.reset();
      setPending(null);
    };
  }, [enabled]);

  return pending;
}
