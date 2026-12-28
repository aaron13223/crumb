/** @fileoverview Water log backed by SQLite. */
import type Database from 'better-sqlite3';
import type {WaterEntry} from '../../schemas/log.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {NewWaterEntry, WaterService} from '../contracts/log.ts';
import type {Clock, Settings} from '../contracts/platform.ts';
import {newId} from '../db/ids.ts';
import {normalizeText, singular, wordsOf} from '../text/normalize.ts';

const WATER_WORDS = new Set(['water', 'paani', 'pani']);
const PLAIN_WATER_WORDS = new Set([
  ...WATER_WORDS,
  'plain',
  'still',
  'cold',
  'warm',
  'hot',
  'room',
  'normal',
  'regular',
  'pure',
  'fresh',
  'clean',
  'filtered',
  'boiled',
  'mineral',
  'drinking',
  'tap',
  'natural',
  'spring',
  'a',
  'an',
  'the',
  'of',
  'some',
  'with',
  'glass',
  'cup',
  'bottle',
  'ml',
  'millilitre',
  'milliliter',
  'l',
  'litre',
  'liter',
  'ice',
  'iced',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'half',
  'full',
]);

interface WaterRow {
  readonly id: string;
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly ml: number;
  readonly exact_words: string | null;
  readonly deleted_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const SELECT_COLUMNS =
  'id, food_day, eaten_at, ml, exact_words, deleted_at, created_at, updated_at';

function toEntry(row: WaterRow): WaterEntry {
  return {
    id: row.id,
    food_day: row.food_day,
    eaten_at: row.eaten_at,
    ml: row.ml,
    exact_words: row.exact_words,
    deleted: row.deleted_at !== null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function unitKey(unit: string): string {
  return wordsOf(normalizeText(unit)).map(singular).join(' ');
}

/** Water entries in `main.db`, with millilitre totals by food day. */
export class SqliteWaterService implements WaterService {
  private readonly db: Database.Database;
  private readonly clock: Clock;
  private readonly settings: Settings;

  constructor(db: Database.Database, clock: Clock, settings: Settings) {
    this.db = db;
    this.clock = clock;
    this.settings = settings;
  }

  toMl(amount: number, unit: string): number {
    const key = unitKey(unit);
    if (key === 'ml' || key === 'millilitre' || key === 'milliliter') {
      return amount;
    }
    if (key === 'l' || key === 'litre' || key === 'liter') {
      return amount * 1000;
    }
    if (key === 'glass') return amount * this.settings.glassMl;
    if (key === 'bottle') return amount * this.settings.bottleMl;
    throw new CrumbError(
      'unknown_unit',
      `Unknown water unit "${unit}". Use ml, l, glass or bottle.`,
    );
  }

  isPlainWater(words: string): boolean {
    const tokens = wordsOf(normalizeText(words)).map(singular);
    if (!tokens.some(token => WATER_WORDS.has(token))) return false;
    return tokens.every(
      token =>
        PLAIN_WATER_WORDS.has(token) ||
        /^\d+(\.\d+)?(ml|l|millilitre|milliliter|litre|liter)?$/.test(token),
    );
  }

  add(entry: NewWaterEntry): WaterEntry {
    const id = newId('water');
    this.insert(
      id,
      entry.food_day,
      entry.eaten_at,
      entry.ml,
      entry.exact_words,
    );
    return this.get(id);
  }

  get(id: string): WaterEntry {
    const row = this.row(id);
    if (row === undefined) {
      throw new CrumbError('not_found', `Water entry ${id} was not found.`);
    }
    return toEntry(row);
  }

  update(id: string, patch: Partial<NewWaterEntry>): WaterEntry {
    const current = this.get(id);
    if (current.deleted) {
      throw new CrumbError(
        'deleted',
        `Water entry ${id} is deleted. Restore it before changing it.`,
      );
    }
    const foodDay = patch.food_day ?? current.food_day;
    const eatenAt =
      patch.eaten_at === undefined ? current.eaten_at : patch.eaten_at;
    const ml = patch.ml ?? current.ml;
    const exactWords =
      patch.exact_words === undefined ? current.exact_words : patch.exact_words;
    const now = this.clock.now().toISOString();
    this.db
      .prepare(
        `UPDATE water_entries
         SET food_day = ?, eaten_at = ?, ml = ?, exact_words = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(foodDay, eatenAt, ml, exactWords, now, id);
    return this.get(id);
  }

  copyDay(
    fromDay: string,
    toDay: string,
    moveTime?: (eatenAt: string) => string | null,
  ): WaterEntry[] {
    const entries = this.day(fromDay);
    const copy = this.db.transaction(() =>
      entries.map(entry => {
        const eatenAt =
          entry.eaten_at === null || moveTime === undefined
            ? entry.eaten_at
            : moveTime(entry.eaten_at);
        return this.copyRow(entry, toDay, eatenAt);
      }),
    );
    return copy();
  }

  copy(id: string, toDay: string, eatenAt: string | null): WaterEntry {
    const source = this.get(id);
    if (source.deleted) {
      throw new CrumbError(
        'deleted',
        `Water entry ${id} is deleted. Restore it before copying it.`,
      );
    }
    return this.copyRow(source, toDay, eatenAt);
  }

  remove(id: string): boolean {
    const row = this.row(id);
    if (row === undefined || row.deleted_at !== null) return false;
    const now = this.clock.now().toISOString();
    this.db
      .prepare(
        'UPDATE water_entries SET deleted_at = ?, updated_at = ? WHERE id = ?',
      )
      .run(now, now, id);
    return true;
  }

  restore(id: string): boolean {
    const row = this.row(id);
    if (row === undefined || row.deleted_at === null) return false;
    const now = this.clock.now().toISOString();
    this.db
      .prepare(
        'UPDATE water_entries SET deleted_at = NULL, updated_at = ? WHERE id = ?',
      )
      .run(now, id);
    return true;
  }

  day(foodDay: string): WaterEntry[] {
    const rows = this.db
      .prepare(
        `SELECT ${SELECT_COLUMNS} FROM water_entries
         WHERE food_day = ? AND deleted_at IS NULL
         ORDER BY eaten_at IS NULL, eaten_at, rowid`,
      )
      .all(foodDay) as WaterRow[];
    return rows.map(toEntry);
  }

  total(foodDay: string): number | null {
    const row = this.db
      .prepare(
        `SELECT SUM(ml) AS total FROM water_entries
         WHERE food_day = ? AND deleted_at IS NULL`,
      )
      .get(foodDay) as {total: number | null} | undefined;
    return row === undefined || row.total === null ? null : row.total;
  }

  private row(id: string): WaterRow | undefined {
    return this.db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM water_entries WHERE id = ?`)
      .get(id) as WaterRow | undefined;
  }

  private copyRow(
    source: WaterEntry,
    toDay: string,
    eatenAt: string | null,
  ): WaterEntry {
    const id = newId('water');
    this.insert(id, toDay, eatenAt, source.ml, source.exact_words);
    return this.get(id);
  }

  private insert(
    id: string,
    foodDay: string,
    eatenAt: string | null,
    ml: number,
    exactWords: string | null,
  ): void {
    const now = this.clock.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO water_entries
         (id, food_day, eaten_at, ml, exact_words, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, foodDay, eatenAt, ml, exactWords, now, now);
  }
}
