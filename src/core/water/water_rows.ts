/** @fileoverview Rows of `water_entries`: columns and conversion. */
import type {WaterEntry} from '../../schemas/log.ts';
import {madeByOfRow} from '../log/made_by.ts';
import type {MadeByRow} from '../log/made_by.ts';

/** One row, as `WATER_COLUMNS` reads it. */
export interface WaterRow extends MadeByRow {
  readonly id: string;
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly ml: number;
  readonly exact_words: string | null;
  readonly time_assumed: number;
  readonly version: number;
  readonly deleted_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/** The columns of a `WaterRow`, for a SELECT. */
export const WATER_COLUMNS = [
  'id',
  'food_day',
  'eaten_at',
  'ml',
  'exact_words',
  'made_by_key',
  'made_by_item',
  'time_assumed',
  'version',
  'deleted_at',
  'created_at',
  'updated_at',
].join(', ');

/** The public form of a row. */
export function toWaterEntry(row: WaterRow): WaterEntry {
  return {
    id: row.id,
    food_day: row.food_day,
    eaten_at: row.eaten_at,
    ml: row.ml,
    exact_words: row.exact_words,
    made_by: madeByOfRow(row),
    time_assumed: row.time_assumed !== 0,
    version: row.version,
    deleted: row.deleted_at !== null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
