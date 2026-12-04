import { Bell } from "lucide-react";
import { formatLongDate, formatShortDate, isDue, type Reminder } from "../lib/reminders";

interface ReminderChipProps {
  reminder: Reminder;
  today: string;
  /** Opens the reminder dialog of the issue. */
  onEdit: () => void;
}

/** The bell on a row or card: the short date, or "Due" once the day has come. */
export function ReminderChip({ reminder, today, onEdit }: ReminderChipProps) {
  const due = isDue(reminder, today);
  const label = `${due ? "Due, r" : "R"}eminder on ${formatLongDate(reminder.date)}${reminder.note ? `: ${reminder.note}` : ""}`;
  return (
    <button
      type="button"
      className={`reminder-chip${due ? " is-due" : ""}`}
      aria-label={label}
      title={`${due ? "Due " : ""}${formatLongDate(reminder.date)}${reminder.note ? ` - ${reminder.note}` : ""}`}
      onClick={(event) => {
        event.stopPropagation();
        onEdit();
      }}
    >
      <Bell size={11} aria-hidden="true" />
      <span>{due ? "Due" : formatShortDate(reminder.date)}</span>
    </button>
  );
}
