/** @fileoverview How often and when a food was logged before. */
import type Database from 'better-sqlite3';

/** The log history of one food, over all its keys. */
export interface EatenHistory {
  /** Number of live log entries with these keys. */
  readonly uses: number;
  /** The latest eaten time, or the food day when no time was stored. */
  readonly last_eaten_at: string | null;
}

/** Reads the previous log history of a food. */
export interface EatenBefore {
  /** Give all keys of the food. Null when it was never logged. */
  get(foodKeys: readonly string[]): EatenHistory | null;
}

/** Reads `log_entries` in `main.db`. */
export class SqliteEatenBefore implements EatenBefore {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  get(foodKeys: readonly string[]): EatenHistory | null {
    if (foodKeys.length === 0) return null;
    const marks = foodKeys.map(() => '?').join(',');
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS uses,
           MAX(COALESCE(eaten_at, food_day)) AS last_eaten_at
         FROM log_entries
         WHERE deleted_at IS NULL AND food_key IN (${marks})`,
      )
      .get(...foodKeys) as
      {uses: number; last_eaten_at: string | null} | undefined;
    if (row === undefined || row.uses === 0) return null;
    return {uses: row.uses, last_eaten_at: row.last_eaten_at};
  }
}
