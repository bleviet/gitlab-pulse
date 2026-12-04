import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { X } from "lucide-react";
import { formatShortDate, MAX_NOTE_LENGTH, isDateKey, quickPicks, type Reminder } from "../lib/reminders";
import { getLocalDateKey } from "../lib/standup";

interface ReminderDialogProps {
  issueId: number;
  /** For display and as the snapshot saved with the reminder, e.g. `group/project#12`. */
  issueRef: string;
  title: string;
  existing?: Reminder;
  onSave: (reminder: Reminder) => void;
  onRemove: () => void;
  onClose: () => void;
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';

/** "Remind me": a day in the user's calendar and an optional note. A quick button saves at once. */
export function ReminderDialog({
  issueId,
  issueRef,
  title,
  existing,
  onSave,
  onRemove,
  onClose,
}: ReminderDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const [date, setDate] = useState(existing?.date ?? "");
  const [note, setNote] = useState(existing?.note ?? "");
  // Read when the dialog opens, so a page left open past midnight offers the right days.
  const [today] = useState(() => getLocalDateKey());
  const picks = quickPicks(today);
  const validDate = isDateKey(date) && date >= today;

  useEffect(() => {
    const opener = document.activeElement;
    firstRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  const save = (day: string) => {
    onSave({ issueId, date: day, note, ref: issueRef, title });
    onClose();
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (validDate) save(date);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape") {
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

  const quick = [
    { label: "Tomorrow", day: picks.tomorrow },
    { label: "Next Monday", day: picks.nextMonday },
    { label: "In a week", day: picks.inAWeek },
  ];

  return (
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        ref={dialogRef}
        className="modal-card reminder-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        noValidate
        onKeyDown={handleKeyDown}
        onSubmit={handleSubmit}
      >
        <div className="new-issue-head">
          <h2 id={titleId}>Remind me</h2>
          <button type="button" className="insights-icon-btn" aria-label="Close" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <p className="reminder-issue">
          <span className="reminder-issue-ref">{issueRef}</span> {title}
        </p>

        <div className="reminder-quick" role="group" aria-label="Quick dates">
          {quick.map((pick, index) => (
            <button
              key={pick.label}
              ref={index === 0 ? firstRef : undefined}
              type="button"
              className="insights-btn-secondary"
              onClick={() => save(pick.day)}
            >
              <span>{pick.label}</span>
              <span className="reminder-quick-date">{formatShortDate(pick.day)}</span>
            </button>
          ))}
        </div>

        <div className="new-issue-field">
          <label htmlFor={`${titleId}-date`}>Date</label>
          <input
            id={`${titleId}-date`}
            type="date"
            className="issue-drawer-input"
            min={today}
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </div>

        <div className="new-issue-field">
          <label htmlFor={`${titleId}-note`}>Note (optional)</label>
          <input
            id={`${titleId}-note`}
            type="text"
            className="issue-drawer-input"
            maxLength={MAX_NOTE_LENGTH}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>

        <div className="issue-drawer-row new-issue-actions">
          {existing && (
            <button
              type="button"
              className="insights-btn-secondary"
              onClick={() => {
                onRemove();
                onClose();
              }}
            >
              Remove
            </button>
          )}
          <button type="submit" className="insights-btn-primary" disabled={!validDate}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
