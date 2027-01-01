/** @fileoverview The one way to change a stored food or water entry. */
import type Database from 'better-sqlite3';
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

/** An entry as it was before a change. */
export interface OldEntry {
  /** All columns of the row at that time, by name. */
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
    const row = db
      .prepare(`SELECT * FROM ${change.table} WHERE id = ?`)
      .get(change.id) as (ColumnValues & {version: number}) | undefined;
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

/** Reads an old version of an entry. `null` = there is no such version. */
export function readOldEntry(
  db: Database.Database,
  id: string,
  version: number,
): OldEntry | null {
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
  return {row: JSON.parse(text) as ColumnValues, image_ids: imageIds};
}
