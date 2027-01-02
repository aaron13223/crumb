/** @fileoverview Rows of `log_entries`: columns, order and conversion. */
import {MEALS} from '../../schemas/common.ts';
import type {Meal, Nutrients} from '../../schemas/common.ts';
import type {LogEntry} from '../../schemas/log.ts';
import {partialFrom, withPartial} from '../nutrition/nutrients.ts';
import {madeByOfRow} from './made_by.ts';
import type {MadeByRow} from './made_by.ts';

/** One row, as `LOG_SELECT` reads it. */
export interface LogRow extends MadeByRow {
  readonly seq: number;
  readonly id: string;
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly meal: Meal;
  readonly name: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly grams: number | null;
  readonly kcal: number | null;
  readonly protein_g: number | null;
  readonly carbs_g: number | null;
  readonly fat_g: number | null;
  readonly fibre_g: number | null;
  readonly sugar_g: number | null;
  readonly sodium_mg: number | null;
  readonly micros_json: string;
  readonly partial_json: string;
  readonly food_key: string | null;
  readonly source: string;
  readonly exact_words: string | null;
  readonly flags_json: string;
  readonly logged_from: string | null;
  readonly log_group: string | null;
  readonly time_assumed: number;
  readonly version: number;
  readonly deleted_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/** The fields that decide the order of entries. */
export interface OrderKey {
  readonly food_day: string;
  readonly meal: Meal;
  readonly eaten_at: string | null;
  readonly created_at: string;
  readonly seq: number;
}

const LOG_COLUMNS = [
  'id',
  'food_day',
  'eaten_at',
  'meal',
  'name',
  'amount',
  'unit',
  'grams',
  'kcal',
  'protein_g',
  'carbs_g',
  'fat_g',
  'fibre_g',
  'sugar_g',
  'sodium_mg',
  'micros_json',
  'partial_json',
  'food_key',
  'source',
  'exact_words',
  'flags_json',
  'logged_from',
  'log_group',
  'made_by_key',
  'made_by_item',
  'time_assumed',
  'version',
  'deleted_at',
  'created_at',
  'updated_at',
].join(', ');

/**
 * `eaten_at` for a SELECT that finds the usual or the latest foods. A usual
 * time is a guess, so there it counts as no time.
 */
export const KNOWN_EATEN_AT =
  'CASE WHEN time_assumed = 0 THEN eaten_at END AS eaten_at';

/** The columns of a `LogRow`, for a SELECT. */
export const LOG_SELECT = `rowid AS seq, ${LOG_COLUMNS}`;

/** Plain text order, not by locale. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compares real instants. An unknown time comes last. */
export function compareTimes(a: string | null, b: string | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const left = Date.parse(a);
  const right = Date.parse(b);
  if (Number.isNaN(left) || Number.isNaN(right)) return compareText(a, b);
  return left - right;
}

/** The order key of a row. */
export function orderKeyOf(row: LogRow): OrderKey {
  return {
    food_day: row.food_day,
    meal: row.meal,
    eaten_at: row.eaten_at,
    created_at: row.created_at,
    seq: row.seq,
  };
}

/** By day, meal, time, creation, and then row number. */
export function compareOrderKeys(a: OrderKey, b: OrderKey): number {
  const day = compareText(a.food_day, b.food_day);
  if (day !== 0) return day;
  const meal = MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal);
  if (meal !== 0) return meal;
  const time = compareTimes(a.eaten_at, b.eaten_at);
  if (time !== 0) return time;
  const created = compareTimes(a.created_at, b.created_at);
  if (created !== 0) return created;
  return a.seq - b.seq;
}

/** Order of rows. See `compareOrderKeys`. */
export function compareLogRows(a: LogRow, b: LogRow): number {
  return compareOrderKeys(orderKeyOf(a), orderKeyOf(b));
}

function parseStringArray(text: string): string[] {
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function parseMicros(text: string): Record<string, number> {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  const result: Record<string, number> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'number') result[key] = item;
  }
  return result;
}

/** Nutrients of a row. */
export function rowNutrients(row: LogRow): Nutrients {
  const nutrients: Nutrients = {
    kcal: row.kcal,
    protein_g: row.protein_g,
    carbs_g: row.carbs_g,
    fat_g: row.fat_g,
    fibre_g: row.fibre_g,
    sugar_g: row.sugar_g,
    sodium_mg: row.sodium_mg,
    micros: parseMicros(row.micros_json),
  };
  return withPartial(nutrients, partialFrom(JSON.parse(row.partial_json)));
}

/** The public form of a row. */
export function toLogEntry(row: LogRow): LogEntry {
  return {
    id: row.id,
    food_day: row.food_day,
    eaten_at: row.eaten_at,
    meal: row.meal,
    name: row.name,
    amount: row.amount,
    unit: row.unit,
    grams: row.grams,
    nutrients: rowNutrients(row),
    food_key: row.food_key,
    source: row.source,
    exact_words: row.exact_words,
    flags: parseStringArray(row.flags_json),
    images: [],
    logged_from: row.logged_from,
    log_group: row.log_group,
    made_by: madeByOfRow(row),
    time_assumed: row.time_assumed !== 0,
    version: row.version,
    deleted: row.deleted_at !== null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
