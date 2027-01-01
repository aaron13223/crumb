/** @fileoverview Gives a time to each stored entry that has none. */
import type Database from 'better-sqlite3';
import type {Meal} from '../../schemas/common.ts';
import type {Clock} from '../contracts/platform.ts';
import {SqliteSettingsService} from '../settings/settings_service.ts';
import {ClockDayRules} from './day_rules.ts';

interface BlankRow {
  readonly id: string;
  readonly food_day: string;
  /** `null` for water. */
  readonly meal: Meal | null;
}

const BLANK_ROWS = {
  log_entries:
    'SELECT id, food_day, meal FROM log_entries WHERE eaten_at IS NULL',
  water_entries:
    'SELECT id, food_day, NULL AS meal FROM water_entries WHERE eaten_at IS NULL',
} as const;

/**
 * Gives each food and water entry without a time the usual time and the mark,
 * also a deleted entry. This is not an edit: `version` and `updated_at` stay,
 * and there is no old version. It returns the number of changed entries.
 */
export function fillEntryTimes(
  db: Database.Database,
  timezone: string,
  clock: Clock,
): number {
  const settings = new SqliteSettingsService(db, clock);
  return db.transaction(() => {
    const userSettings = settings.read();
    const rules = new ClockDayRules(clock, timezone, {
      read: () => userSettings,
    });
    // Many entries share a day and a meal.
    const times = new Map<string, string>();
    const timeOf = ({food_day: foodDay, meal}: BlankRow): string => {
      const key = `${foodDay} ${meal ?? 'water'}`;
      let time = times.get(key);
      if (time === undefined) {
        time = rules.usualTime(foodDay, meal);
        times.set(key, time);
      }
      return time;
    };
    let filled = 0;
    for (const [table, select] of Object.entries(BLANK_ROWS)) {
      const update = db.prepare(
        `UPDATE ${table} SET eaten_at = ?, time_assumed = 1 WHERE id = ?`,
      );
      for (const row of db.prepare(select).all() as BlankRow[]) {
        update.run(timeOf(row), row.id);
        filled++;
      }
    }
    return filled;
  })();
}
