/** @fileoverview Local time formatting and moves between food days. */
import {CrumbError} from '../contracts/errors.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

const LOCAL_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;

// A new formatter for each time is slow when there are many entries.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'longOffset',
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
}

/** True for a date whose local times Crumb can calculate. */
export function hasLocalTimes(day: string): boolean {
  // A year with a sign or a leading 0 has no correct local time. The
  // calculation also reads the offsets of the days near the date.
  return [-2, 2].every(days => /^[1-9]\d{3}-/.test(addDays(day, days)));
}

/** True for a time that has a form which Crumb can read again. */
export function isLocalIso(text: string): boolean {
  return LOCAL_ISO.test(text);
}

/** The time as ISO 8601 with the offset of the timezone, to the second. */
export function toLocalIso(date: Date, timezone: string): string {
  const parts = formatterFor(timezone).formatToParts(date);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const offset = get('timeZoneName').replace('GMT', '') || '+00:00';
  return (
    `${get('year')}-${get('month')}-${get('day')}` +
    `T${get('hour')}:${get('minute')}:${get('second')}${offset}`
  );
}

/** `Date.UTC`, but the years 0 to 99 stay as they are. */
function utcMs(
  day: string,
  hour: number,
  minute: number,
  second: number,
): number {
  const date = new Date(Date.UTC(2000, 0, 1, hour, minute, second));
  date.setUTCFullYear(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)),
  );
  return date.getTime();
}

function dayNumber(day: string): number {
  return utcMs(day, 0, 0, 0) / DAY_MS;
}

/** The calendar date some days after or before a date. */
export function addDays(day: string, amount: number): string {
  return new Date((dayNumber(day) + amount) * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function localEpochMs(date: Date, timezone: string): number {
  const local = toLocalIso(date, timezone);
  return Date.UTC(
    Number(local.slice(0, 4)),
    Number(local.slice(5, 7)) - 1,
    Number(local.slice(8, 10)),
    Number(local.slice(11, 13)),
    Number(local.slice(14, 16)),
    Number(local.slice(17, 19)),
  );
}

function offsetMsAt(date: Date, timezone: string): number {
  return localEpochMs(date, timezone) - date.getTime();
}

/**
 * The instant of a local clock time. A time that occurs two times gives the
 * first one. A time that does not occur moves forward by the gap.
 */
export function resolveWallTime(
  day: string,
  hour: number,
  minute: number,
  second: number,
  timezone: string,
): Date {
  const wall = utcMs(day, hour, minute, second);
  const offsets = new Set<number>([
    offsetMsAt(new Date(wall - DAY_MS), timezone),
    offsetMsAt(new Date(wall), timezone),
    offsetMsAt(new Date(wall + DAY_MS), timezone),
  ]);
  const candidates: number[] = [];
  for (const offset of offsets) {
    const candidate = wall - offset;
    if (offsetMsAt(new Date(candidate), timezone) === offset) {
      candidates.push(candidate);
    }
  }
  candidates.sort((left, right) => left - right);
  const first = candidates[0];
  if (first !== undefined) return new Date(first);
  // A missing clock time in a spring change moves forward by the gap.
  return new Date(wall - Math.min(...offsets));
}

/**
 * Moves an entry to another food day. It keeps the local clock time and the
 * number of calendar days between the entry and its food day. The result can
 * be later than now.
 */
export function moveTime(
  eatenAt: string,
  fromDay: string,
  toDay: string,
  timezone: string,
): string {
  const local = toLocalIso(new Date(eatenAt), timezone);
  const localDay = local.slice(0, 10);
  const targetDay = addDays(toDay, dayNumber(localDay) - dayNumber(fromDay));
  if (hasLocalTimes(targetDay)) {
    const moved = toLocalIso(
      resolveWallTime(
        targetDay,
        Number(local.slice(11, 13)),
        Number(local.slice(14, 16)),
        Number(local.slice(17, 19)),
        timezone,
      ),
      timezone,
    );
    if (isLocalIso(moved)) return moved;
  }
  throw new CrumbError(
    'invalid_input',
    `Crumb cannot move a time to food day ${toDay}. Send a different to_day.`,
  );
}
