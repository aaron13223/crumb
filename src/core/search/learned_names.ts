/** @fileoverview Learned names stored in main.db. */
import type Database from 'better-sqlite3';
import type {LearnedName, LearnedNames} from '../contracts/food_lookup.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {Clock} from '../contracts/platform.ts';
import {normalizeText} from '../text/normalize.ts';

interface LearnedRow {
  readonly words: string;
  readonly food_key: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly corrected: number;
  readonly uses: number;
}

function toLearned(row: LearnedRow): LearnedName {
  return {
    words: row.words,
    food_key: row.food_key,
    amount: row.amount,
    unit: row.unit,
    corrected: row.corrected === 1,
    uses: row.uses,
  };
}

/** Reads and writes learned food names in `main.db`. */
export class SqliteLearnedNames implements LearnedNames {
  private readonly db: Database.Database;
  private readonly clock: Clock;

  constructor(db: Database.Database, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  get(words: string): LearnedName | null {
    const normalized = normalizeText(words);
    if (normalized === '') return null;
    const row = this.db
      .prepare(
        `SELECT words, food_key, amount, unit, corrected, uses
         FROM learned_names WHERE words = ?`,
      )
      .get(normalized) as LearnedRow | undefined;
    return row === undefined ? null : toLearned(row);
  }

  learn(name: Omit<LearnedName, 'uses'>): void {
    const words = normalizeText(name.words);
    if (words === '') {
      throw new CrumbError(
        'invalid_input',
        'A learned name must have at least one word.',
      );
    }
    const updatedAt = this.clock.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO learned_names
           (words, food_key, amount, unit, corrected, uses, updated_at)
         VALUES (@words, @food_key, @amount, @unit, @corrected, 1, @updated_at)
         ON CONFLICT(words) DO UPDATE SET
           food_key = CASE
             WHEN learned_names.corrected = 1 AND excluded.corrected = 0
               THEN learned_names.food_key
             ELSE excluded.food_key
           END,
           amount = CASE
             WHEN learned_names.corrected = 1 AND excluded.corrected = 0
               THEN learned_names.amount
             ELSE excluded.amount
           END,
           unit = CASE
             WHEN learned_names.corrected = 1 AND excluded.corrected = 0
               THEN learned_names.unit
             ELSE excluded.unit
           END,
           corrected = CASE
             WHEN learned_names.corrected = 1 OR excluded.corrected = 1
               THEN 1
             ELSE 0
           END,
           uses = learned_names.uses + 1,
           updated_at = excluded.updated_at`,
      )
      .run({
        words,
        food_key: name.food_key,
        amount: name.amount,
        unit: name.unit,
        corrected: name.corrected ? 1 : 0,
        updated_at: updatedAt,
      });
  }

  list(): LearnedName[] {
    const rows = this.db
      .prepare(
        `SELECT words, food_key, amount, unit, corrected, uses
         FROM learned_names ORDER BY words`,
      )
      .all() as LearnedRow[];
    return rows.map(toLearned);
  }
}
