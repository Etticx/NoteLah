export function localDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function parseDay(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

export function shiftDay(value: string, offset: number): string {
  const date = parseDay(value);
  date.setDate(date.getDate() + offset);
  return localDate(date);
}

export function friendlyDay(value: string, options?: Intl.DateTimeFormatOptions): string {
  return parseDay(value).toLocaleDateString("en-GB", options ?? { weekday: "long", day: "numeric", month: "long" });
}

export function completionDay(timestamp: string): string {
  return localDate(new Date(timestamp));
}

export function dayRange(end: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => shiftDay(end, index - count + 1));
}

export function shiftMonth(value: string, months: number): string {
  const [year, month, day] = value.split("-").map(Number);
  const last = new Date(year, month - 1 + months + 1, 0).getDate();
  // Clamp so 31 January repeats on the last day of February, not in March.
  return localDate(new Date(year, month - 1 + months, Math.min(day, last), 12));
}

/** "today", "tomorrow", or the full day. */
export function relativeDay(value: string, today = localDate()): string {
  return value === today ? "today" : value === shiftDay(today, 1) ? "tomorrow" : friendlyDay(value);
}

/** Minutes the user says they have ("I have 2 hours"), within the planner's limits. */
export function minutesIn(text: string, fallback = 240): number {
  const match = /(\d+(?:\.\d+)?)[\s-]*(hours?|hrs?|h|jam|minutes?|mins?|minit)\b/i.exec(text);
  return match ? Math.min(480, Math.max(5, Math.round(Number(match[1]) * (/^[hj]/i.test(match[2]) ? 60 : 1)))) : fallback;
}

/** "Plan tomorrow" plans tomorrow. "Plan my day, slides are due tomorrow" still plans today. */
export function planDayIn(text: string, today = localDate()): string {
  return /\bplan\b[^,.;?!]{0,20}\btomorrow\b(?!['’]s)/i.test(text) ? shiftDay(today, 1) : today;
}
