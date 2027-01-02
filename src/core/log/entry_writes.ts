/** @fileoverview The one way to change a stored food or water entry. */
import type Database from 'better-sqlite3';
import {CrumbError} from '../contracts/errors.ts';
import {checkVersion} from '../db/versions.ts';

/** The tables whose rows keep their old versions. */
export type EntryTable = 'log_entries' | 'water_entries';

/** A new value for each column that changes. */
export type ColumnValues = Readonly<Record<string, string | number | null>>;

/** One change of one entry. */
export interface EntryChange {
  readonly table: EntryTable;
  readonly id: string;
  /** `version` and `updated_at` change by themselves. */
  readonly set: ColumnValues;
  /** The version that the client read. Absent = no check. */
  readonly version?: number | undefined;
  /** The present time, as ISO 8601. */
  readonly now: string;
}

/** One exact state of an entry. */
export interface EntryVersion {
  /**
   * All columns of the row in that version, by name. An old version does not
   * have a column from a later migration, so each such column has its present
   * value.
   */
  readonly row: ColumnValues;
  /** The image IDs in order. An image can be deleted or gone now. */
  readonly image_ids: readonly string[];
}

const LABELS = {
  log_entries: 'Log entry',
  water_entries: 'Water entry',
} as const satisfies Record<EntryTable, string>;

/**
 * Checks the version, keeps the old state with its images, writes the columns,
 * and adds 1 to the version. The caller first makes sure that the entry exists
 * and that its deleted state is correct for the change. Change the image links
 * after this call, because it reads the old ones.
 */
export function writeEntry(db: Database.Database, change: EntryChange): void {
  db.transaction(() => {
    const row = presentRow(db, change.table, change.id);
    if (row === undefined) throw new Error(`No row for ${change.id}.`);
    checkVersion(
      `${LABELS[change.table]} ${change.id}`,
      row.version,
      change.version,
    );
    db.prepare(
      `INSERT INTO entry_versions (entry_id, version, row_json, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(change.id, row.version, JSON.stringify(row), change.now);
    db.prepare(
      `INSERT INTO entry_version_images (entry_id, version, image_id, position)
       SELECT target_id, ?, image_id, position FROM image_links
       WHERE target_id = ?`,
    ).run(row.version, change.id);
    const columns = Object.keys(change.set);
    const sets = [
      ...columns.map(column => `${column} = ?`),
      'version = version + 1',
      'updated_at = ?',
    ];
    db.prepare(
      `UPDATE ${change.table} SET ${sets.join(', ')} WHERE id = ?`,
    ).run(
      ...columns.map(column => change.set[column] ?? null),
      change.now,
      change.id,
    );
  })();
}

function presentRow(
  db: Database.Database,
  table: EntryTable,
  id: string,
): (ColumnValues & {version: number}) | undefined {
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as
    (ColumnValues & {version: number}) | undefined;
}

/**
 * Reads the present version or an old version of an entry. `null` = there is no
 * such entry or version.
 */
export function readEntryVersion(
  db: Database.Database,
  table: EntryTable,
  id: string,
  version: number,
): EntryVersion | null {
  const present = presentRow(db, table, id);
  if (present === undefined) return null;
  if (present.version === version) {
    const imageIds = db
      .prepare(
        `SELECT image_id FROM image_links
         WHERE target_id = ? ORDER BY position`,
      )
      .pluck()
      .all(id) as string[];
    return {row: present, image_ids: imageIds};
  }
  const text = db
    .prepare(
      'SELECT row_json FROM entry_versions WHERE entry_id = ? AND version = ?',
    )
    .pluck()
    .get(id, version) as string | undefined;
  if (text === undefined) return null;
  const imageIds = db
    .prepare(
      `SELECT image_id FROM entry_version_images
       WHERE entry_id = ? AND version = ? ORDER BY position`,
    )
    .pluck()
    .all(id, version) as string[];
  return {
    row: {...present, ...(JSON.parse(text) as ColumnValues)},
    image_ids: imageIds,
  };
}

/** The error for a version that does not exist. `advice` says what to send. */
export function missingVersionError(
  table: EntryTable,
  id: string,
  version: number,
  present: number,
  advice: string,
): CrumbError {
  return new CrumbError(
    'not_found',
    `${LABELS[table]} ${id} has no version ${version}. It is at version ${present}. ${advice} ` +
      'Changes made before the update to 0.10.0 have no old version.',
  );
}

/**
 * Reads the exact version that a copy uses. Throws `not_found`, then `deleted`
 * if the entry was deleted in that version.
 */
export function readCopySource(
  db: Database.Database,
  table: EntryTable,
  id: string,
  version: number,
): EntryVersion {
  const present = presentRow(db, table, id);
  if (present === undefined) {
    throw new CrumbError(
      'not_found',
      `${LABELS[table]} ${id} was not found. Check the ID and try again.`,
    );
  }
  const found = readEntryVersion(db, table, id, version);
  if (found === null) {
    throw missingVersionError(
      table,
      id,
      version,
      present.version,
      `Send a version from 1 to ${present.version}.`,
    );
  }
  if (found.row['deleted_at'] !== null) {
    throw new CrumbError(
      'deleted',
      `${LABELS[table]} ${id} is deleted at version ${version}. ` +
        'Send the version before the delete in entries.',
    );
  }
  return found;
}
