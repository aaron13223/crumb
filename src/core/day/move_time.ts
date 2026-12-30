/** @fileoverview Local time formatting and moves between food days. */
const DAY_MS = 24 * 60 * 60 * 1000;

/** The time as ISO 8601 with the offset of the timezone, to the second. */
export function toLocalIso(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'longOffset',
  }).formatToParts(date);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const offset = get('timeZoneName').replace('GMT', '') || '+00:00';
  return (
    `${get('year')}-${get('month')}-${get('day')}` +
    `T${get('hour')}:${get('minute')}:${get('second')}${offset}`
  );
}

function dayNumber(day: string): number {
  return (
    Date.UTC(
      Number(day.slice(0, 4)),
      Number(day.slice(5, 7)) - 1,
      Number(day.slice(8, 10)),
    ) / DAY_MS
  );
}

function addDays(day: string, amount: number): string {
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

function resolveWallTime(
  day: string,
  hour: number,
  minute: number,
  second: number,
  timezone: string,
): Date {
  const wall = Date.UTC(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)),
    hour,
    minute,
    second,
  );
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
 * number of calendar days between the entry and its food day. It returns null
 * when the new time is later than now.
 */
export function moveTime(
  eatenAt: string,
  fromDay: string,
  toDay: string,
  timezone: string,
  now: Date,
): string | null {
  const local = toLocalIso(new Date(eatenAt), timezone);
  const localDay = local.slice(0, 10);
  const targetDay = addDays(toDay, dayNumber(localDay) - dayNumber(fromDay));
  // A year outside 0000 to 9999 has a sign, and no time is known there.
  if (!/^\d{4}-/.test(targetDay)) return null;
  const candidate = resolveWallTime(
    targetDay,
    Number(local.slice(11, 13)),
    Number(local.slice(14, 16)),
    Number(local.slice(17, 19)),
    timezone,
  );
  if (candidate.getTime() > now.getTime()) return null;
  return toLocalIso(candidate, timezone);
}
