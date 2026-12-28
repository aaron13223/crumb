import {describe, expect, it} from 'vitest';
import {FixedClock, memoryMain} from '../../../tests/fixtures/core.ts';
import {CrumbError} from '../contracts/errors.ts';
import {DEFAULT_USER_SETTINGS} from '../contracts/settings.ts';
import {SqliteSettingsService} from './settings_service.ts';

function crumbError(action: () => unknown): CrumbError | null {
  try {
    action();
  } catch (error) {
    return error instanceof CrumbError ? error : null;
  }
  return null;
}

function rowCount(db: ReturnType<typeof memoryMain>): number {
  return db.prepare('SELECT count(*) FROM settings').pluck().get() as number;
}

describe('SqliteSettingsService', () => {
  it('reads the defaults when no row exists', () => {
    const db = memoryMain();
    try {
      const service = new SqliteSettingsService(db, new FixedClock());
      expect(service.read()).toEqual(DEFAULT_USER_SETTINGS);
      const first = service.read();
      first.meal_times[0] = {time: '01:00', meal: 'snack'};
      expect(service.read()).toEqual(DEFAULT_USER_SETTINGS);
    } finally {
      db.close();
    }
  });

  it('reads the stored row', () => {
    const db = memoryMain();
    try {
      const mealTimes = [
        {time: '06:30', meal: 'breakfast'},
        {time: '00:00', meal: 'snack'},
      ];
      db.prepare(
        'INSERT INTO settings (id, meal_times_json, day_start, updated_at) VALUES (1, ?, ?, ?)',
      ).run(JSON.stringify(mealTimes), '04:00', '2026-12-27T00:00:00.000Z');
      const service = new SqliteSettingsService(db, new FixedClock());
      expect(service.read()).toEqual({
        meal_times: mealTimes,
        day_start: '04:00',
      });
    } finally {
      db.close();
    }
  });

  it('returns the settings for an empty save and writes nothing', () => {
    const db = memoryMain();
    try {
      const service = new SqliteSettingsService(db, new FixedClock());
      expect(service.save({})).toEqual(DEFAULT_USER_SETTINGS);
      expect(rowCount(db)).toBe(0);
    } finally {
      db.close();
    }
  });

  it('sorts the sent meal times before it stores them', () => {
    const db = memoryMain();
    try {
      const service = new SqliteSettingsService(db, new FixedClock());
      const saved = service.save({
        meal_times: [
          {time: '19:00', meal: 'dinner'},
          {time: '05:00', meal: 'breakfast'},
          {time: '00:00', meal: 'snack'},
        ],
      });
      expect(saved).toEqual({
        meal_times: [
          {time: '00:00', meal: 'snack'},
          {time: '05:00', meal: 'breakfast'},
          {time: '19:00', meal: 'dinner'},
        ],
        day_start: '00:00',
      });
      expect(service.read()).toEqual(saved);
      const row = db
        .prepare('SELECT meal_times_json, day_start, updated_at FROM settings')
        .get() as
        | {
            readonly meal_times_json: string;
            readonly day_start: string;
            readonly updated_at: string;
          }
        | undefined;
      expect(row?.meal_times_json).toBe(JSON.stringify(saved.meal_times));
      expect(row?.day_start).toBe('00:00');
      expect(row?.updated_at).toBe('2026-12-27T07:35:00.000Z');
    } finally {
      db.close();
    }
  });

  it('keeps the fields that the call does not send', () => {
    const db = memoryMain();
    try {
      const service = new SqliteSettingsService(db, new FixedClock());
      const first = service.save({
        meal_times: [{time: '13:00', meal: 'lunch'}],
      });
      const second = service.save({day_start: '04:00'});
      expect(second).toEqual({
        meal_times: first.meal_times,
        day_start: '04:00',
      });
      expect(service.read()).toEqual(second);
      const third = service.save({
        meal_times: [{time: '07:00', meal: 'breakfast'}],
      });
      expect(third).toEqual({
        meal_times: [{time: '07:00', meal: 'breakfast'}],
        day_start: '04:00',
      });
      expect(service.read()).toEqual(third);
    } finally {
      db.close();
    }
  });

  it('accepts one meal and repeated snacks at different times', () => {
    const db = memoryMain();
    try {
      const service = new SqliteSettingsService(db, new FixedClock());
      const single = service.save({
        meal_times: [{time: '12:00', meal: 'lunch'}],
      });
      expect(single.meal_times).toHaveLength(1);
      const saved = service.save({
        meal_times: [
          {time: '19:00', meal: 'dinner'},
          {time: '16:00', meal: 'snack'},
          {time: '03:00', meal: 'snack'},
          {time: '00:00', meal: 'snack'},
        ],
      });
      expect(saved.meal_times).toEqual([
        {time: '00:00', meal: 'snack'},
        {time: '03:00', meal: 'snack'},
        {time: '16:00', meal: 'snack'},
        {time: '19:00', meal: 'dinner'},
      ]);
    } finally {
      db.close();
    }
  });

  it('refuses an empty list and writes nothing', () => {
    const db = memoryMain();
    try {
      const service = new SqliteSettingsService(db, new FixedClock());
      const before = service.save({
        meal_times: [{time: '05:00', meal: 'breakfast'}],
      });
      const error = crumbError(() =>
        service.save({meal_times: [], day_start: '04:00'}),
      );
      expect(error?.code).toBe('invalid_input');
      expect(error?.message).toMatch(/meal_times is empty/);
      expect(service.read()).toEqual(before);
      expect(rowCount(db)).toBe(1);
    } finally {
      db.close();
    }
  });

  it('refuses a repeated start time and writes nothing', () => {
    const db = memoryMain();
    try {
      const service = new SqliteSettingsService(db, new FixedClock());
      const before = service.save({day_start: '00:00'});
      const error = crumbError(() =>
        service.save({
          meal_times: [
            {time: '05:00', meal: 'breakfast'},
            {time: '05:00', meal: 'snack'},
          ],
          day_start: '04:00',
        }),
      );
      expect(error?.code).toBe('invalid_input');
      expect(error?.message).toMatch(/05:00/);
      expect(service.read()).toEqual(before);
      expect(rowCount(db)).toBe(1);
    } finally {
      db.close();
    }
  });

  it('refuses a repeated meal that is not snack and writes nothing', () => {
    const db = memoryMain();
    try {
      const service = new SqliteSettingsService(db, new FixedClock());
      const error = crumbError(() =>
        service.save({
          meal_times: [
            {time: '05:00', meal: 'breakfast'},
            {time: '08:00', meal: 'breakfast'},
          ],
        }),
      );
      expect(error?.code).toBe('invalid_input');
      expect(error?.message).toMatch(/breakfast/);
      expect(rowCount(db)).toBe(0);
    } finally {
      db.close();
    }
  });

  it('refuses an invalid day start and writes nothing', () => {
    const db = memoryMain();
    try {
      const service = new SqliteSettingsService(db, new FixedClock());
      const before = service.save({
        meal_times: [{time: '05:00', meal: 'breakfast'}],
      });
      const error = crumbError(() =>
        service.save({
          meal_times: [{time: '06:00', meal: 'lunch'}],
          day_start: '25:00',
        }),
      );
      expect(error?.code).toBe('invalid_input');
      expect(error?.message).toMatch(/HH:MM/);
      expect(service.read()).toEqual(before);
    } finally {
      db.close();
    }
  });
});
