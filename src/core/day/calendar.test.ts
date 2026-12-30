import {describe, expect, it} from 'vitest';
import {
  addDays,
  dayCount,
  eachDay,
  startOfWeek,
  weekdayIndex,
} from './calendar.ts';

describe('calendar', () => {
  it('adds and counts days across a year end', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(dayCount('2026-12-27', '2027-01-02')).toBe(7);
    expect(eachDay('2026-12-30', '2027-01-01')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
    ]);
    expect(eachDay('2026-12-02', '2026-12-01')).toEqual([]);
  });

  it('starts a week on Monday', () => {
    // 2026-12-27 is a Sunday.
    expect(weekdayIndex('2026-12-27')).toBe(6);
    expect(startOfWeek('2026-12-27')).toBe('2026-12-21');
    expect(startOfWeek('2026-12-28')).toBe('2026-12-28');
  });
});
