import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { SmilePlus } from "lucide-react";
import { REACTION_CHOICES, reactionTitle } from "../lib/reactions";
import type { IssueReaction } from "../lib/types";

const COLUMNS = 4;

interface ReactionBarProps {
  reactions: IssueReaction[];
  /** Toggles the emoji; null when reactions can be read but not changed. A refusal throws. */
  onToggle: ((choice: { name: string; emoji: string }) => Promise<void>) | null;
}

function AddReaction({ disabled, onPick }: { disabled: boolean; onPick: (name: string, emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[0]?.focus();
    const onMouseDown = (e: MouseEvent) => {
      if (e.target instanceof Node && !wrapRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Tab") {
      setOpen(false);
      return;
    }
    const last = REACTION_CHOICES.length - 1;
    const current = itemRefs.current.findIndex((item) => item === document.activeElement);
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS };
    let target: number;
    if (e.key === "Home") target = 0;
    else if (e.key === "End") target = last;
    else if (step[e.key] !== undefined) {
      const next = current + (step[e.key] ?? 0);
      const wraps = e.key === "ArrowRight" || e.key === "ArrowLeft";
      target = wraps ? (next + last + 1) % (last + 1) : Math.min(Math.max(next, 0), last);
    } else return;
    e.preventDefault();
    itemRefs.current[target]?.focus();
  };

  return (
    <div className="reaction-add" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="reaction-pill reaction-add-button"
        aria-label="Add reaction"
        title="Add reaction"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) setOpen((was) => !was);
        }}
      >
        <SmilePlus size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="reaction-menu" role="menu" aria-label="Add reaction" onKeyDown={handleKeyDown}>
          {REACTION_CHOICES.map((choice, index) => (
            <button
              key={choice.name}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              type="button"
              role="menuitem"
              className="reaction-choice"
              tabIndex={-1}
              aria-label={`:${choice.name}:`}
              title={`:${choice.name}:`}
              onClick={() => {
                close();
                onPick(choice.name, choice.emoji);
              }}
            >
              <span aria-hidden="true">{choice.emoji}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The reactions of the description or a comment as toggle pills, with a picker to add one. */
export function ReactionBar({ reactions, onToggle }: ReactionBarProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (reactions.length === 0 && onToggle === null) return null;

  const toggle = async (name: string, emoji: string) => {
    if (onToggle === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onToggle({ name, emoji });
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Could not change the reaction");
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <div className="reaction-bar" role="group" aria-label="Reactions">
      {reactions.map((reaction) =>
        onToggle === null ? (
          <span
            key={reaction.name}
            className="reaction-pill"
            aria-label={`${reaction.count} reacted with :${reaction.name}:`}
            role="img"
            title={reactionTitle(reaction)}
          >
            <span aria-hidden="true">{reaction.emoji}</span> {reaction.count}
          </span>
        ) : (
          <button
            key={reaction.name}
            type="button"
            className="reaction-pill"
            aria-pressed={reaction.mine}
            aria-label={`:${reaction.name}: ${reaction.count}`}
            title={reactionTitle(reaction)}
            aria-disabled={busy}
            onClick={() => void toggle(reaction.name, reaction.emoji)}
          >
            <span aria-hidden="true">{reaction.emoji}</span> {reaction.count}
          </button>
        ),
      )}
      {onToggle !== null && <AddReaction disabled={busy} onPick={(name, emoji) => void toggle(name, emoji)} />}
      {error && (
        <span className="issue-drawer-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
