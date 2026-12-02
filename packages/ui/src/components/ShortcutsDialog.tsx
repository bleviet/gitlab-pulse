import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { X } from "lucide-react";
import { cheatSheetRows, GROUPS } from "../lib/keymap";

interface ShortcutsDialogProps {
  enabled: boolean;
  onChangeEnabled: (enabled: boolean) => void;
  onClose: () => void;
}

const FOCUSABLE = 'button, input, [href], [tabindex]:not([tabindex="-1"])';

/** The cheat sheet: every binding by group and the switch that turns the single-key shortcuts off. */
export function ShortcutsDialog({ enabled, onChangeEnabled, onClose }: ShortcutsDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "?") {
      // Marked as handled so the window listener of the keymap does not toggle it open again.
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const nodes = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
    const first = nodes?.[0];
    const last = nodes?.[nodes.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal-card shortcuts-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <div className="new-issue-head">
          <h2 id={titleId}>Keyboard shortcuts</h2>
          <button
            ref={closeRef}
            type="button"
            className="pulse-icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        <label className="shortcuts-toggle">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => onChangeEnabled(event.target.checked)}
          />
          <span>Keyboard shortcuts (vim-style)</span>
        </label>
        <p className="shortcuts-note">
          {enabled
            ? "Type a number before a key to repeat it, as in 5j. Esc cancels a started sequence. Ctrl+[ works as Esc everywhere."
            : "The single-key shortcuts are off. Ctrl/Cmd+K and Esc (or Ctrl+[) still work."}
        </p>

        <div className="shortcuts-groups">
          {GROUPS.map((group) => (
            <section key={group} className="shortcuts-group" aria-label={group}>
              <h3>{group}</h3>
              <dl>
                {cheatSheetRows(group).map((row) => (
                  <div key={row.label} className="shortcuts-row">
                    <dt>{row.label}</dt>
                    <dd>
                      {row.sequences.map((sequence) => (
                        <span key={sequence.join(" ")} className="shortcuts-keys">
                          {sequence.map((key, index) => (
                            <kbd key={index} className="kbd">
                              {key}
                            </kbd>
                          ))}
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <p className="shortcuts-note">
          Space and Shift+Space page the list where VS Code reserves Ctrl+D. Ctrl/Cmd+K also
          focuses the search.
        </p>
      </div>
    </div>
  );
}
