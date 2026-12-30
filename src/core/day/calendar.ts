/**
 * @fileoverview Calendar arithmetic on food days (`YYYY-MM-DD`). The input must
 * be a real date.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function toMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

function fromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The day `amount` days after `day`. A negative amount goes back. */
export function addDays(day: string, amount: number): string {
  return fromMs(toMs(day) + amount * DAY_MS);
}

/** The number of days from `from` to `to`, with both ends. */
export function dayCount(from: string, to: string): number {
  return Math.round((toMs(to) - toMs(from)) / DAY_MS) + 1;
}

/** Each day from `from` to `to`, with both ends. Empty if `from` is later. */
export function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

/** 0 for Monday up to 6 for Sunday. */
export function weekdayIndex(day: string): number {
  return (new Date(toMs(day)).getUTCDay() + 6) % 7;
}

/** The Monday of the week of `day`. */
export function startOfWeek(day: string): string {
  return addDays(day, -weekdayIndex(day));
}
