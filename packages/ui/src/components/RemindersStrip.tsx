import type { MouseEvent } from "react";
import { BellRing } from "lucide-react";
import { issueReference } from "../lib/projectInventory";
import { dueReminders, formatShortDate, type RemindersApi } from "../lib/reminders";
import type { IssueItem } from "../lib/types";

interface RemindersStripProps {
  reminders: RemindersApi;
  /** Every issue of the dashboard data by id: the strip ignores the filters and the scope. */
  issueById: ReadonlyMap<number, IssueItem>;
  onShowIssue: (issueId: number) => void;
  /** The last due reminder is gone and the strip disappears: where focus goes instead. */
  onEmptied?: () => void;
}

/** The reminders whose day has come, with Done and Snooze. Renders nothing when none is due. */
export function RemindersStrip({ reminders, issueById, onShowIssue, onEmptied }: RemindersStripProps) {
  const due = dueReminders(reminders.items, reminders.today);
  if (due.length === 0) return null;

  // Done and Snooze both take the row out of the list: focus goes to its neighbour first.
  const act = (event: MouseEvent<HTMLButtonElement>, run: () => void) => {
    const row = event.currentTarget.closest("li");
    const neighbour = row?.nextElementSibling ?? row?.previousElementSibling;
    const target = neighbour?.querySelector("button");
    if (target) target.focus();
    else onEmptied?.();
    run();
  };

  return (
    <section className="reminders-strip" aria-label="Reminders due">
      <h3 className="reminders-strip-title">
        <BellRing size={13} aria-hidden="true" />
        <span>Reminders due ({due.length})</span>
      </h3>
      <ul>
        {due.map((reminder) => {
          const issue = issueById.get(reminder.issueId);
          const ref = issue ? issueReference(issue) : (reminder.ref ?? `#${reminder.issueId}`);
          const title = issue?.title ?? reminder.title ?? "";
          return (
            <li key={reminder.issueId} className="reminders-strip-row">
              <span className="reminders-strip-ref">{ref}</span>
              {issue ? (
                <button type="button" className="reminders-strip-title-btn" onClick={() => onShowIssue(issue.id)}>
                  {title}
                </button>
              ) : (
                <span className="reminders-strip-title-text">{title}</span>
              )}
              {issue?.state === "closed" && <span className="reminders-strip-tag">closed</span>}
              {!issue && <span className="reminders-strip-tag">not in the synced data</span>}
              {reminder.note && <span className="reminders-strip-note">{reminder.note}</span>}
              <span className="reminders-strip-date">{formatShortDate(reminder.date)}</span>
              <span className="reminders-strip-actions">
                <button type="button" onClick={(e) => act(e, () => reminders.remove(reminder.issueId))}>
                  Done
                </button>
                <button type="button" onClick={(e) => act(e, () => reminders.snooze(reminder.issueId, 1))}>
                  Snooze 1 day
                </button>
                <button type="button" onClick={(e) => act(e, () => reminders.snooze(reminder.issueId, 7))}>
                  Snooze 1 week
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
