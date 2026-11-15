import type { Task } from "../src/lib/model";

/** Missed reminders older than this are skipped so reopening the app never floods notifications. */
export const REMINDER_GRACE_MS = 12 * 60 * 60 * 1000;

/** Unfinished tasks whose reminder is due and not yet shown; marks them as shown in `notified`. */
export function dueReminders(tasks: Task[], now: number, notified: Set<string>): Task[] {
  const due = tasks.filter((task) => {
    if (!task.remindAt || task.completedAt) return false;
    const at = Date.parse(task.remindAt);
    return at <= now && now - at <= REMINDER_GRACE_MS && !notified.has(`${task.id}@${task.remindAt}`);
  });
  for (const task of due) notified.add(`${task.id}@${task.remindAt}`);
  return due;
}
