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

const spoken: [RegExp, string][] = [[/\b(?:half an hour|setengah jam|half hour)\b/gi, "30 minutes"], [/\band a half hours?\b/gi, ".5 hours"], [/\bsejam\b/gi, "1 jam"], [/\b(?:an?|one|satu)(?=[\s-]*(?:hours?|jam|\.5 hours))/gi, "1"], [/\b(?:two|dua)(?=[\s-]*(?:hours?|jam|\.5 hours))/gi, "2"], [/\b(?:three|tiga)(?=[\s-]*(?:hours?|jam|\.5 hours))/gi, "3"], [/\b(?:four|empat)(?=[\s-]*(?:hours?|jam|\.5 hours))/gi, "4"], [/(\d)\s+\.5/g, "$1.5"],
  ...Object.entries({ "forty[\\s-]five": 45, "lima belas": 15, "dua puluh": 20, "tiga puluh": 30, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90, lima: 5, sepuluh: 10 }).map(([word, value]): [RegExp, string] => [new RegExp(`\\b${word}(?=[\\s-]*(?:minutes?|mins?|minit)\\b)`, "gi"), String(value)])];
/** Minutes the user says they have ("I have 2 hours", "1h30m", "setengah jam"), within the planner's limits. */
export function minutesIn(text: string, fallback = 240): number {
  const plain = spoken.reduce((result, [pattern, value]) => result.replace(pattern, value), text);
  const hours = /(\d+(?:\.\d+)?)[\s-]*(?:hours?|hrs?|h|jam)(?![a-z])/i.exec(plain), minutes = /(\d+)[\s-]*(?:minutes?|mins?|minit|m)\b/i.exec(plain);
  return hours || minutes ? Math.min(480, Math.max(5, Math.round(Number(hours?.[1] ?? 0) * 60 + Number(minutes?.[1] ?? 0)))) : fallback;
}

const TOMORROW = "(?:tomorrow|tmr|tmrw|tomoro|esok)";
/** "What should I do tomorrow?" plans tomorrow. "Plan my day, slides are due tomorrow" and "finish it by tomorrow" still plan today. */
export function planDayIn(text: string, today = localDate()): string {
  // "do" and "buat" stay close to the day: "do slides for class tomorrow" is about the class. So is "plan slides for the meeting tomorrow".
  const asked = new RegExp(`(?:\\b(?:plan|schedule|rancang|susun)\\b[^,.;?!]{0,80}|\\b(?:do|buat)\\b[^,.;?!]{0,20})(?<!\\b(?:by|due|before|until|is|are|sebelum)\\s)(?<!\\bfor (?:the|my|our|an?) (?:\\w+ ){1,3})\\b${TOMORROW}\\b(?!['’]s)|^${TOMORROW}\\b[^.;?!]{0,30}\\b(?:plan|do|buat)\\b`, "i");
  return asked.test(text) ? shiftDay(today, 1) : today;
}
/** The day a list should move to ("move this plan to tomorrow", "add it to today"). `only` means the message asks for nothing else. */
export function movesTo(text: string, today = localDate()): { day: string; only: boolean } | null {
  const match = new RegExp(`^(\\W*(?:(?:pls|please|can you|ok|okay|yes)\\W+)*)(?:move|put|add|save|change|shift|do|make|schedule) (?:it|them|this|these|those|all|everything|the|my)(?: (?:plan|list|tasks?|all))? (?:(?:to|for|on|into) )?(?:(${TOMORROW})|today|hari ini)\\b(?!['’]s)(.*)$`, "i").exec(text.trim());
  return match && { day: match[2] ? shiftDay(today, 1) : today, only: /^\W*(?:pls|please)?\W*$/i.test(match[3]) };
}
