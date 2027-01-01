import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import {
  FixedClock,
  memoryMain,
  nutrients,
} from '../../../tests/fixtures/core.ts';
import {ClockDayRules} from '../day/day_rules.ts';
import {crumbError} from '../flow/test_helpers.ts';
import {SqliteLogService} from '../log/log_service.ts';
import {SqliteDayStatusService} from './day_status_service.ts';

const TODAY = '2026-12-27';
const PAST = '2026-12-26';
const OLDER = '2026-12-25';
const NEXT = '2026-12-28';

function setup(timezone = 'Asia/Kolkata', dayStart = '00:00') {
  const db: Database.Database = memoryMain();
  const clock = new FixedClock();
  const rules = new ClockDayRules(clock, timezone, {
    read: () => ({day_start: dayStart, meal_times: []}),
  });
  const days = new SqliteDayStatusService({db, clock, rules});
  const log = new SqliteLogService(db, clock);
  const addFood = (foodDay: string): string => {
    const [entry] = log.add([
      {
        food_day: foodDay,
        eaten_at: null,
        meal: 'lunch',
        name: 'Test Food',
        amount: 1,
        unit: 'serving',
        grams: null,
        nutrients: nutrients({kcal: 100}),
        food_key: null,
        source: 'stated',
        exact_words: null,
        flags: [],
      },
    ]);
    if (entry === undefined) throw new Error('no entry');
    return entry.id;
  };
  return {db, clock, days, log, addFood};
}

function storedRows(db: Database.Database): unknown[] {
  return db.prepare('SELECT food_day, status FROM day_status').all();
}

describe('SqliteDayStatusService', () => {
  it('has no status for a day without a stored one', () => {
    const {days} = setup();
    expect(days.get(PAST)).toBeNull();
    expect(days.range(OLDER, TODAY).size).toBe(0);
  });

  it('stores, replaces and clears a status', () => {
    const {db, days, addFood} = setup();
    addFood(PAST);
    days.set(PAST, 'complete');
    expect(days.get(PAST)).toBe('complete');
    days.set(PAST, 'incomplete');
    expect(days.get(PAST)).toBe('incomplete');
    days.set(PAST, null);
    expect(days.get(PAST)).toBeNull();
    expect(storedRows(db)).toEqual([{food_day: PAST, status: null}]);
  });

  it('clears a day that has nothing stored, also a future day', () => {
    const {db, days} = setup();
    days.set(PAST, null);
    days.set(NEXT, null);
    expect(storedRows(db)).toEqual([
      {food_day: PAST, status: null},
      {food_day: NEXT, status: null},
    ]);
  });

  it('adds 1 to the version for each change, also for a clear', () => {
    const {days} = setup();
    expect(days.versions(PAST, PAST).size).toBe(0);
    expect(days.set(PAST, 'incomplete', 0)).toBe(1);
    expect(days.set(PAST, null, 1)).toBe(2);
    expect(days.versions(PAST, PAST).get(PAST)).toBe(2);
    expect(days.set(PAST, 'fast')).toBe(3);
  });

  it('refuses an old version and writes nothing, also after a clear', () => {
    const {db, days} = setup();
    days.set(PAST, 'incomplete', 0);
    days.set(PAST, null, 1);
    for (const old of [0, 1]) {
      const error = crumbError(() => days.set(PAST, 'incomplete', old));
      expect(error?.code).toBe('version_conflict');
      expect(error?.details).toEqual({version: 2});
    }
    expect(storedRows(db)).toEqual([{food_day: PAST, status: null}]);
  });

  it('accepts incomplete with and without food, and fast for today', () => {
    const {days, addFood} = setup();
    addFood(PAST);
    days.set(PAST, 'incomplete');
    days.set(OLDER, 'incomplete');
    days.set(TODAY, 'fast');
    expect(days.get(PAST)).toBe('incomplete');
    expect(days.get(OLDER)).toBe('incomplete');
    expect(days.get(TODAY)).toBe('fast');
  });

  it.each(['complete', 'incomplete', 'fast'] as const)(
    'refuses %s for a future day',
    status => {
      const {db, days, addFood} = setup();
      addFood(NEXT);
      const error = crumbError(() => days.set(NEXT, status));
      expect(error?.code).toBe('invalid_input');
      expect(error?.message).toContain(`on or before ${TODAY}`);
      expect(error?.message).toContain('status null');
      expect(storedRows(db)).toEqual([]);
    },
  );

  it('uses the food day of the day start for the future check', () => {
    // It is 13:05 on 27 December. The food day of 27 December starts at 14:00.
    const {days} = setup('Asia/Kolkata', '14:00');
    expect(crumbError(() => days.set(TODAY, 'fast'))?.code).toBe(
      'invalid_input',
    );
    days.set(PAST, 'fast');
    expect(days.get(PAST)).toBe('fast');
  });

  it('uses the food day of the timezone for the future check', () => {
    // 13:05 in India is 21:35 on 26 December in Honolulu.
    const {days} = setup('Pacific/Honolulu');
    expect(crumbError(() => days.set(TODAY, 'fast'))?.code).toBe(
      'invalid_input',
    );
    days.set(PAST, 'fast');
    expect(days.get(PAST)).toBe('fast');
  });

  it('refuses fast on a day with food and keeps the stored status', () => {
    const {db, days, addFood} = setup();
    addFood(PAST);
    days.set(PAST, 'incomplete');
    const error = crumbError(() => days.set(PAST, 'fast'));
    expect(error?.code).toBe('invalid_input');
    expect(error?.message).toContain('complete or incomplete');
    expect(error?.message).toContain('delete_item');
    expect(storedRows(db)).toEqual([{food_day: PAST, status: 'incomplete'}]);
  });

  it('refuses complete on a day without food', () => {
    const {db, days, log, addFood} = setup();
    log.remove(addFood(PAST));
    const error = crumbError(() => days.set(PAST, 'complete'));
    expect(error?.code).toBe('invalid_input');
    expect(error?.message).toContain('status fast');
    expect(error?.message).toContain('status incomplete');
    expect(storedRows(db)).toEqual([]);
  });

  it('does not apply fast while the day has food', () => {
    const {days, log, addFood} = setup();
    days.set(PAST, 'fast');
    const id = addFood(PAST);
    expect(days.get(PAST)).toBeNull();
    expect(days.range(PAST, PAST).size).toBe(0);
    log.remove(id);
    expect(days.get(PAST)).toBe('fast');
  });

  it('does not apply complete after the last entry is deleted', () => {
    const {days, log, addFood} = setup();
    const first = addFood(PAST);
    const second = addFood(PAST);
    days.set(PAST, 'complete');
    log.remove(first);
    expect(days.get(PAST)).toBe('complete');
    log.remove(second);
    expect(days.get(PAST)).toBeNull();
    expect(days.range(PAST, PAST).size).toBe(0);
    log.restore(second);
    expect(days.get(PAST)).toBe('complete');
  });

  it('gives the statuses that apply in a range, with both ends', () => {
    const {days, log, addFood} = setup();
    days.set('2026-12-20', 'incomplete');
    days.set('2026-12-21', 'fast');
    days.set('2026-12-22', 'fast');
    addFood('2026-12-22');
    addFood('2026-12-23');
    days.set('2026-12-23', 'complete');
    const id = addFood('2026-12-24');
    days.set('2026-12-24', 'complete');
    log.remove(id);
    days.set(OLDER, 'incomplete');
    days.set(PAST, 'fast');
    expect([...days.range('2026-12-21', OLDER)]).toEqual([
      ['2026-12-21', 'fast'],
      ['2026-12-23', 'complete'],
      [OLDER, 'incomplete'],
    ]);
  });
});
