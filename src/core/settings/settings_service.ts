/** @fileoverview SQLite user settings. */
import type Database from 'better-sqlite3';
import {settingsSchema} from '../../schemas/settings.ts';
import type {SaveSettingsInput, UserSettings} from '../../schemas/settings.ts';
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
    throw new CrumbError(
      'invalid_input',
      'Saving settings is not ready. Send an empty call to read the settings.',
    );
  }
}
