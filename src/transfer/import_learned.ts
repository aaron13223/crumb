/** @fileoverview Imports learned food names from a JSON file. */
import type Database from 'better-sqlite3';
import {CrumbError} from '../core/contracts/errors.ts';
import type {Clock} from '../core/contracts/platform.ts';
import {foodKeySchema} from '../schemas/common.ts';
import {normalizeText, wordsOf} from '../core/text/normalize.ts';

const MAX_WORDS = 6;

/** What importing a learned-name map did. */
export interface LearnedImportReport {
  readonly added: number;
  readonly updated: number;
  readonly skipped: number;
}

/** Options of `importLearned`. */
export interface ImportLearnedOptions {
  readonly db: Database.Database;
  readonly json: string;
  readonly clock?: Clock;
}

interface LearnedRow {
  readonly words: string;
  readonly foodKey: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly corrected: boolean;
  readonly uses: number;
  readonly updatedAt: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseMap(json: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CrumbError('invalid_input', `The file is not JSON: ${message}`);
  }
  if (!isObject(parsed)) {
    throw new CrumbError(
      'invalid_input',
      'The file must be an object of words to lists.',
    );
  }
  return parsed;
}

function optionalString(
  value: unknown,
): {ok: true; value: string | null} | {ok: false} {
  if (value === undefined || value === null) return {ok: true, value: null};
  if (typeof value !== 'string') return {ok: false};
  const text = value.trim();
  return {ok: true, value: text === '' ? null : text};
}

function optionalNumber(
  value: unknown,
  positive: boolean,
): {ok: true; value: number | null} | {ok: false} {
  if (value === undefined || value === null) return {ok: true, value: null};
  if (typeof value !== 'number' || !Number.isFinite(value)) return {ok: false};
  if (positive && value <= 0) return {ok: false};
  if (!positive && value < 0) return {ok: false};
  return {ok: true, value};
}

function toLearnedRow(
  words: string,
  entry: Record<string, unknown>,
  fallbackNow: string,
): LearnedRow | null {
  const foodKey = foodKeySchema.safeParse(entry['food_key']);
  if (!foodKey.success) return null;
  const corrected = entry['corrected'];
  if (corrected !== undefined && typeof corrected !== 'boolean') return null;
  const count = entry['count'];
  if (
    count !== undefined &&
    (typeof count !== 'number' || !Number.isInteger(count) || count < 0)
  ) {
    return null;
  }
  const quantity = optionalNumber(entry['quantity'], true);
  if (!quantity.ok) return null;
  const measure = optionalString(entry['measure']);
  if (!measure.ok) return null;
  const lastUsed = optionalString(entry['last_used']);
  if (!lastUsed.ok) return null;

  return {
    words,
    foodKey: foodKey.data,
    amount: quantity.value,
    unit: measure.value,
    corrected: corrected === true,
    uses: count ?? 1,
    updatedAt: lastUsed.value ?? fallbackNow,
  };
}

/**
 * Imports the map into `learned_names`. A key with more than one entry or more
 * than six words is skipped, because it would teach an incorrect name. The import
 * runs in one transaction and reports how many names were added, updated or
 * skipped.
 */
export function importLearned(
  options: ImportLearnedOptions,
): LearnedImportReport {
  const map = parseMap(options.json);
  const fallbackNow =
    options.clock?.now().toISOString() ?? new Date().toISOString();
  const rows: LearnedRow[] = [];
  let skipped = 0;

  for (const [rawWords, value] of Object.entries(map)) {
    if (!Array.isArray(value) || value.length !== 1) {
      skipped++;
      continue;
    }
    const words = normalizeText(rawWords);
    if (words === '' || wordsOf(words).length > MAX_WORDS) {
      skipped++;
      continue;
    }
    const entry = value[0];
    if (!isObject(entry)) {
      skipped++;
      continue;
    }
    const row = toLearnedRow(words, entry, fallbackNow);
    if (row === null) {
      skipped++;
      continue;
    }
    rows.push(row);
  }

  const exists = options.db.prepare(
    'SELECT 1 FROM learned_names WHERE words = ?',
  );
  const insert = options.db.prepare(
    `INSERT INTO learned_names
       (words, food_key, amount, unit, corrected, uses, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = options.db.prepare(
    `UPDATE learned_names
     SET food_key = ?, amount = ?, unit = ?, corrected = ?, uses = ?,
         updated_at = ?
     WHERE words = ?`,
  );

  return options.db.transaction(() => {
    let added = 0;
    let updated = 0;
    for (const row of rows) {
      const corrected = row.corrected ? 1 : 0;
      if (exists.get(row.words) === undefined) {
        insert.run(
          row.words,
          row.foodKey,
          row.amount,
          row.unit,
          corrected,
          row.uses,
          row.updatedAt,
        );
        added++;
      } else {
        update.run(
          row.foodKey,
          row.amount,
          row.unit,
          corrected,
          row.uses,
          row.updatedAt,
          row.words,
        );
        updated++;
      }
    }
    return {added, updated, skipped};
  })();
}
