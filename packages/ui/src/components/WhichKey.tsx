import { continuations, displayKey, type KeyContext, type PendingState } from "../lib/keymap";

interface WhichKeyProps {
  pending: PendingState | null;
  context: KeyContext;
}

/** A small hint listing the keys that complete a started sequence such as `g`. */
export function WhichKey({ pending, context }: WhichKeyProps) {
  const next = pending && pending.keys.length > 0 ? continuations(pending.keys, context) : [];
  const typed = pending ? `${pending.count ?? ""}${pending.keys.map(displayKey).join(" ")}` : "";
  // The status region stays in the page so that a screen reader announces what is put into it.
  return (
    <div className="which-key-region" role="status">
      {pending && next.length > 0 && (
        <div className="which-key">
          <div className="which-key-head">
            <kbd className="kbd">{typed}</kbd>
            <span>then</span>
          </div>
          <ul className="which-key-list">
            {next.map(({ next: key, binding }) => (
              <li key={`${key}:${binding.id}`}>
                <kbd className="kbd">{displayKey(key)}</kbd>
                <span>{binding.label}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
