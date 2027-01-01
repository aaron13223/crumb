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
  /** Batched `get` for one search. The result has the same order. */
  getMany?(
    foodKeys: readonly (readonly string[])[],
  ): readonly (EatenHistory | null)[];
}

// A usual time is a guess, so the food day counts there.
const LAST_EATEN =
  'COALESCE(CASE WHEN time_assumed = 0 THEN eaten_at END, food_day)';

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
           MAX(${LAST_EATEN}) AS last_eaten_at
         FROM log_entries
         WHERE deleted_at IS NULL AND food_key IN (${marks})`,
      )
      .get(...foodKeys) as
      {uses: number; last_eaten_at: string | null} | undefined;
    if (row === undefined || row.uses === 0) return null;
    return {uses: row.uses, last_eaten_at: row.last_eaten_at};
  }

  getMany(
    foodKeys: readonly (readonly string[])[],
  ): readonly (EatenHistory | null)[] {
    if (foodKeys.length === 0) return [];
    const unique = [...new Set(foodKeys.flatMap(keys => [...new Set(keys)]))];
    if (unique.length === 0) return foodKeys.map(() => null);
    const marks = unique.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT food_key, COUNT(*) AS uses,
           MAX(${LAST_EATEN}) AS last_eaten_at
         FROM log_entries
         WHERE deleted_at IS NULL AND food_key IN (${marks})
         GROUP BY food_key`,
      )
      .all(...unique) as Array<{
      readonly food_key: string;
      readonly uses: number;
      readonly last_eaten_at: string | null;
    }>;
    const byKey = new Map(rows.map(row => [row.food_key, row]));
    return foodKeys.map(keys => {
      let uses = 0;
      let last: string | null = null;
      for (const key of new Set(keys)) {
        const row = byKey.get(key);
        if (row === undefined) continue;
        uses += row.uses;
        if (
          row.last_eaten_at !== null &&
          (last === null || row.last_eaten_at > last)
        ) {
          last = row.last_eaten_at;
        }
      }
      return uses === 0 ? null : {uses, last_eaten_at: last};
    });
  }
}
