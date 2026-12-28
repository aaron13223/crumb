import {describe, expect, it} from 'vitest';
import {FixedClock, memoryMain} from '../../../tests/fixtures/core.ts';
import {CrumbError} from '../contracts/errors.ts';
import {DEFAULT_USER_SETTINGS} from '../contracts/settings.ts';
import {SqliteSettingsService} from './settings_service.ts';

function codeOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof CrumbError ? error.code : undefined;
  }
  return undefined;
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
      const count = db.prepare('SELECT count(*) FROM settings').pluck().get();
      expect(count).toBe(0);
    } finally {
      db.close();
    }
  });

  it('reports that a save with fields is not ready', () => {
    const db = memoryMain();
    try {
      const service = new SqliteSettingsService(db, new FixedClock());
      let message = '';
      try {
        service.save({day_start: '01:00'});
      } catch (error) {
        message = error instanceof Error ? error.message : '';
      }
      expect(message).toMatch(/not ready/);
      expect(codeOf(() => service.save({day_start: '01:00'}))).toBe(
        'invalid_input',
      );
      const count = db.prepare('SELECT count(*) FROM settings').pluck().get();
      expect(count).toBe(0);
    } finally {
      db.close();
    }
  });
});
