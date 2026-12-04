# How to set a reminder on an issue

For: people who want to come back to an issue on a given day.

This solves: remembering to look at an issue again without leaving a note
somewhere else.

It works the same in the browser, the VS Code extension and the desktop app.

## Set a reminder

1. Select the issue: click its row, or move the keyboard cursor with `j` and `k`.
2. Press `b`, or click the bell in the header of the issue drawer. The
   **Remind me** dialog opens.
3. Click **Tomorrow**, **Next Monday** or **In a week**. The reminder is saved at
   once and the dialog closes. Each button shows its date.

For another day, pick it in the **Date** field (days in the past are not
accepted), optionally type a note of up to 140 characters, and click **Save**.

An issue has one reminder: setting it again replaces the old one. To change or
remove it, press `b` again, or click its chip, and use **Save** or **Remove**.
To change only the note of a reminder that is already due, pick a new date or a
quick date as well, because **Save** does not accept a day in the past.

## See your reminders

- A bell chip with the date appears on the issue's row (in the board, on its
  card). On the day itself, and after it, the chip says **Due**. Hover over it
  to see the date and the note.
- When at least one reminder is due, a **Reminders due (n)** list appears above
  the issues. It shows every due reminder, oldest first, whatever filters or scope
  you have set. Click the title to open the issue. A reminder whose issue is
  closed is tagged **closed**; one whose issue is not in the synced data (for
  example because the scope of the sync changed) is tagged **not in the synced
  data** and shows the reference and title saved with it.
- Once you have a reminder, a bell appears in the top bar. Its number counts
  all your reminders in a neutral colour; when some are due, it counts only the
  due ones and turns to the accent colour. Click it to show only the issues that have a
  reminder; the filter shows as a **Reminders** chip, which you remove like any
  other filter (**Clear all**, `x`, `X`).

## Finish or postpone

In the **Reminders due** list click **Done** to remove the reminder, or
**Snooze 1 day** or **Snooze 1 week** to move it to that many days after today.

## Where reminders are stored

Reminders are private. They are kept on this device only: nothing is sent to
GitLab or to the Insights server, other people cannot see them, and they are not
part of the link of the page, so a shared link never carries them.

Because of that, reminders are per browser, per VS Code and per desktop app. A
reminder set in the browser does not appear in the VS Code extension, and
another browser profile starts without any. Clearing the site data of the
browser removes them. Several tabs of the same browser stay in sync.

A reminder is a day in your own calendar, in your local time zone.

Reminders are shared by all profiles in the same browser, VS Code or desktop
app, and they are matched by the GitLab issue id. Profiles that point to
different GitLab instances can therefore show each other's reminders, as **not
in the synced data**.

## Related

- [Walk through issues in a standup](run-a-standup.md)
- [Work from the keyboard](work-from-the-keyboard.md)
