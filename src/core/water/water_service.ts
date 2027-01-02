/** @fileoverview Water log backed by SQLite. */
import type Database from 'better-sqlite3';
import type {WaterEntry} from '../../schemas/log.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {NewWaterEntry, WaterService} from '../contracts/log.ts';
import type {Clock, Settings} from '../contracts/platform.ts';
import {newId} from '../db/ids.ts';
import {readCopySource, writeEntry} from '../log/entry_writes.ts';
import type {ColumnValues} from '../log/entry_writes.ts';
import {madeByValues} from '../log/made_by.ts';
import {writeOldVersion} from '../log/write_old_version.ts';
import {normalizeText, singular, wordsOf} from '../text/normalize.ts';
import {WATER_COLUMNS, toWaterEntry} from './water_rows.ts';
import type {WaterRow} from './water_rows.ts';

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
    const now = this.clock.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO water_entries
         (id, food_day, eaten_at, ml, exact_words, time_assumed, created_at,
          updated_at, made_by_key, made_by_item)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        entry.food_day,
        entry.eaten_at,
        entry.ml,
        entry.exact_words,
        entry.time_assumed === true ? 1 : 0,
        now,
        now,
        ...madeByValues(entry.made_by),
      );
    return this.get(id);
  }

  get(id: string): WaterEntry {
    const row = this.row(id);
    if (row === undefined) {
      throw new CrumbError('not_found', `Water entry ${id} was not found.`);
    }
    return toWaterEntry(row);
  }

  update(
    id: string,
    patch: Partial<Omit<NewWaterEntry, 'made_by'>>,
    version?: number,
  ): WaterEntry {
    const current = this.get(id);
    if (current.deleted) {
      throw new CrumbError(
        'deleted',
        `Water entry ${id} is deleted. Restore it before changing it.`,
      );
    }
    this.write(
      id,
      {
        food_day: patch.food_day ?? current.food_day,
        eaten_at:
          patch.eaten_at === undefined ? current.eaten_at : patch.eaten_at,
        time_assumed: (patch.time_assumed ?? current.time_assumed) ? 1 : 0,
        ml: patch.ml ?? current.ml,
        exact_words:
          patch.exact_words === undefined
            ? current.exact_words
            : patch.exact_words,
      },
      version,
    );
    return this.get(id);
  }

  goBack(id: string, toVersion: number, version?: number): readonly string[] {
    const entry = this.get(id);
    if (entry.deleted) {
      throw new CrumbError(
        'deleted',
        `Water entry ${id} is deleted. Restore it before you go back.`,
      );
    }
    return writeOldVersion(this.db, {
      table: 'water_entries',
      label: 'Water entry',
      id,
      present: entry.version,
      toVersion,
      version,
      now: this.clock.now().toISOString(),
    });
  }

  readVersion(id: string, version: number): WaterEntry {
    const found = readCopySource(this.db, 'water_entries', id, version);
    return toWaterEntry(found.row as unknown as WaterRow);
  }

  remove(id: string, version?: number): boolean {
    const row = this.row(id);
    if (row === undefined || row.deleted_at !== null) return false;
    this.write(id, {deleted_at: this.clock.now().toISOString()}, version);
    return true;
  }

  restore(id: string, version?: number): boolean {
    const row = this.row(id);
    if (row === undefined || row.deleted_at === null) return false;
    this.write(id, {deleted_at: null}, version);
    return true;
  }

  day(foodDay: string): WaterEntry[] {
    const rows = this.db
      .prepare(
        `SELECT ${WATER_COLUMNS} FROM water_entries
         WHERE food_day = ? AND deleted_at IS NULL
         ORDER BY eaten_at IS NULL, eaten_at, rowid`,
      )
      .all(foodDay) as WaterRow[];
    return rows.map(toWaterEntry);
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

  private write(
    id: string,
    set: ColumnValues,
    version: number | undefined,
  ): void {
    const now = this.clock.now().toISOString();
    writeEntry(this.db, {table: 'water_entries', id, set, version, now});
  }

  private row(id: string): WaterRow | undefined {
    return this.db
      .prepare(`SELECT ${WATER_COLUMNS} FROM water_entries WHERE id = ?`)
      .get(id) as WaterRow | undefined;
  }
}
