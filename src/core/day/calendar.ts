/**
 * @fileoverview Calendar arithmetic on food days (`YYYY-MM-DD`). The input must
 * be a real date. A result outside year 0000 to 9999 is not a food day, and
 * text comparisons with it give incorrect results. Thus loops count days.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The first day that `YYYY-MM-DD` can show. */
export const FIRST_DAY = '0000-01-01';

/** The last day that `YYYY-MM-DD` can show. */
export const LAST_DAY = '9999-12-31';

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
  const length = Math.max(0, dayCount(from, to));
  return Array.from({length}, (unused, i) => addDays(from, i));
}

/** 0 for Monday up to 6 for Sunday. */
export function weekdayIndex(day: string): number {
  return (new Date(toMs(day)).getUTCDay() + 6) % 7;
}

/**
 * The Monday of the week of `day`. The first week of year 0000 starts on
 * `FIRST_DAY`, because its Monday is not a food day.
 */
export function startOfWeek(day: string): string {
  const back = Math.min(weekdayIndex(day), dayCount(FIRST_DAY, day) - 1);
  return addDays(day, -back);
}
