/** @fileoverview Writes the content of an old version as a new change. */
import type Database from 'better-sqlite3';
import {CrumbError} from '../contracts/errors.ts';
import {checkVersion} from '../db/versions.ts';
import {
  missingVersionError,
  readEntryVersion,
  writeEntry,
} from './entry_writes.ts';
import type {ColumnValues, EntryTable} from './entry_writes.ts';

const NUTRIENT_COLUMNS = [
  'kcal',
  'protein_g',
  'carbs_g',
  'fat_g',
  'fibre_g',
  'sugar_g',
  'sodium_mg',
  'micros_json',
  'partial_json',
] as const;

/**
 * The columns that going back restores, and that a copy takes. All other columns
 * keep their present value. The `made_by` columns are not here, because they
 * say which call made the entry, and no change makes it again.
 */
export const CONTENT_COLUMNS: Readonly<Record<EntryTable, readonly string[]>> =
  {
    log_entries: [
      'food_day',
      'eaten_at',
      'time_assumed',
      'meal',
      'name',
      'amount',
      'unit',
      'grams',
      ...NUTRIENT_COLUMNS,
      'food_key',
      'source',
      'exact_words',
      'flags_json',
    ],
    water_entries: [
      'food_day',
      'eaten_at',
      'time_assumed',
      'ml',
      'exact_words',
    ],
  };

/** One request to go back. */
export interface OldVersionRequest {
  readonly table: EntryTable;
  readonly label: string;
  readonly id: string;
  /** The present version of the entry. */
  readonly present: number;
  readonly toVersion: number;
  /** The version that the client read. Absent = no check. */
  readonly version?: number | undefined;
  /** The present time, as ISO 8601. */
  readonly now: string;
}

/**
 * Checks the version, then the old version, and writes the old content as a new
 * change. The caller first makes sure that the entry exists and is not deleted.
 * Returns the image IDs of the old version. Change the image links after this
 * call.
 */
export function writeOldVersion(
  db: Database.Database,
  request: OldVersionRequest,
): readonly string[] {
  const {table, label, id, present, toVersion, version, now} = request;
  return db.transaction(() => {
    checkVersion(`${label} ${id}`, present, version);
    if (toVersion === present) {
      throw new CrumbError(
        'invalid_input',
        `${label} ${id} is already at version ${present}. Send an older to_version.`,
      );
    }
    const old = readEntryVersion(db, table, id, toVersion);
    if (old === null) {
      const advice =
        present === 1
          ? 'It has no old version.'
          : `Send a to_version from 1 to ${present - 1}.`;
      throw missingVersionError(table, id, toVersion, present, advice);
    }
    const set: ColumnValues = Object.fromEntries(
      CONTENT_COLUMNS[table].map(column => [column, old.row[column] ?? null]),
    );
    writeEntry(db, {table, id, set, version, now});
    return old.image_ids;
  })();
}
