/** @fileoverview SQLite user settings. */
import type Database from 'better-sqlite3';
import {
  clockTimeSchema,
  mealStartSchema,
  settingsSchema,
} from '../../schemas/settings.ts';
import type {
  MealStart,
  SaveSettingsInput,
  UserSettings,
} from '../../schemas/settings.ts';
import {CrumbError} from '../contracts/errors.ts';
import {DEFAULT_USER_SETTINGS} from '../contracts/settings.ts';
import type {SettingsService} from '../contracts/settings.ts';
import type {Clock} from '../contracts/platform.ts';

interface SettingsRow {
  readonly meal_times_json: string;
  readonly day_start: string;
}

function defaults(): UserSettings {
  return {
    meal_times: DEFAULT_USER_SETTINGS.meal_times.map(meal => ({...meal})),
    day_start: DEFAULT_USER_SETTINGS.day_start,
  };
}

function sortedMealTimes(mealTimes: readonly MealStart[]): MealStart[] {
  if (mealTimes.length === 0) {
    throw new CrumbError(
      'invalid_input',
      'meal_times is empty. Send one or more meal starts.',
    );
  }
  if (mealTimes.length > 24) {
    throw new CrumbError(
      'invalid_input',
      'meal_times has more than 24 starts. Send 24 or fewer meal starts.',
    );
  }
  const times = new Set<string>();
  const meals = new Set<string>();
  for (const start of mealTimes) {
    if (!mealStartSchema.safeParse(start).success) {
      throw new CrumbError(
        'invalid_input',
        'meal_times has an invalid start. Send each time as HH:MM and each meal as breakfast, lunch, snack or dinner.',
      );
    }
    if (times.has(start.time)) {
      throw new CrumbError(
        'invalid_input',
        `meal_times has more than one start at ${start.time}. Send one start for each clock time.`,
      );
    }
    if (start.meal !== 'snack') {
      if (meals.has(start.meal)) {
        throw new CrumbError(
          'invalid_input',
          `meal_times has more than one ${start.meal}. Send one start for each meal except snack.`,
        );
      }
      meals.add(start.meal);
    }
    times.add(start.time);
  }
  return [...mealTimes]
    .map(start => ({time: start.time, meal: start.meal}))
    .sort((left, right) => left.time.localeCompare(right.time));
}

/** The stored settings, or the defaults if nothing is stored. */
export function readSettings(db: Database.Database): UserSettings {
  const row = db
    .prepare('SELECT meal_times_json, day_start FROM settings WHERE id = 1')
    .get() as SettingsRow | undefined;
  if (row === undefined) return defaults();
  const mealTimes: unknown = JSON.parse(row.meal_times_json);
  return settingsSchema.parse({
    meal_times: mealTimes,
    day_start: row.day_start,
  });
}

/** User settings in `main.db`. */
export class SqliteSettingsService implements SettingsService {
  private readonly db: Database.Database;
  private readonly clock: Clock;

  constructor(db: Database.Database, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  read(): UserSettings {
    return readSettings(this.db);
  }

  save(input: SaveSettingsInput): UserSettings {
    if (input.meal_times === undefined && input.day_start === undefined) {
      return this.read();
    }
    if (
      input.day_start !== undefined &&
      !clockTimeSchema.safeParse(input.day_start).success
    ) {
      throw new CrumbError(
        'invalid_input',
        `day_start "${input.day_start}" is not a clock time. Send HH:MM from 00:00 to 23:59.`,
      );
    }
    const current = this.read();
    const mealTimes =
      input.meal_times === undefined
        ? current.meal_times.map(meal => ({...meal}))
        : sortedMealTimes(input.meal_times);
    const next: UserSettings = {
      meal_times: mealTimes,
      day_start: input.day_start ?? current.day_start,
    };
    this.db
      .prepare(
        `INSERT INTO settings (id, meal_times_json, day_start, updated_at)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           meal_times_json = excluded.meal_times_json,
           day_start = excluded.day_start,
           updated_at = excluded.updated_at`,
      )
      .run(
        JSON.stringify(next.meal_times),
        next.day_start,
        this.clock.now().toISOString(),
      );
    return next;
  }
}
