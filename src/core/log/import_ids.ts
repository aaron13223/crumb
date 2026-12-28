/** @fileoverview SQLite storage of imported entry IDs. */
import type Database from 'better-sqlite3';
import type {ImportIds, KnownImport} from '../contracts/import_log.ts';
import type {Clock} from '../contracts/platform.ts';

interface ImportJoinRow {
  readonly client_id: string;
  readonly entry_hash: string;
  readonly row_id: string | null;
}

/** Imported entry IDs in `main.db`. */
export class SqliteImportIds implements ImportIds {
  private readonly db: Database.Database;
  private readonly clock: Clock;

  constructor(db: Database.Database, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  find(clientIds: readonly string[]): Map<string, KnownImport> {
    const unique = [...new Set(clientIds)];
    if (unique.length === 0) return new Map();
    const placeholders = unique.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT i.client_id, i.entry_hash, r.row_id
         FROM import_ids i
         LEFT JOIN import_rows r ON r.client_id = i.client_id
         WHERE i.client_id IN (${placeholders})
         ORDER BY i.client_id, r.position`,
      )
      .all(...unique) as ImportJoinRow[];
    const result = new Map<string, KnownImport>();
    for (const row of rows) {
      let known = result.get(row.client_id);
      if (known === undefined) {
        known = {entry_hash: row.entry_hash, row_ids: []};
        result.set(row.client_id, known);
      }
      if (row.row_id !== null) known.row_ids.push(row.row_id);
    }
    return result;
  }

  record(clientId: string, entryHash: string, rowIds: readonly string[]): void {
    const now = this.clock.now().toISOString();
    const write = (): void => {
      this.db
        .prepare(
          'INSERT INTO import_ids (client_id, entry_hash, created_at) VALUES (?, ?, ?)',
        )
        .run(clientId, entryHash, now);
      const insertRow = this.db.prepare(
        'INSERT INTO import_rows (client_id, row_id, position) VALUES (?, ?, ?)',
      );
      rowIds.forEach((rowId, position) => {
        insertRow.run(clientId, rowId, position);
      });
    };
    if (this.db.inTransaction) write();
    else this.db.transaction(write)();
  }
}
