/** @fileoverview SQLite storage of imported entry IDs. */
import type Database from 'better-sqlite3';
import {CrumbError} from '../contracts/errors.ts';
import type {ImportIds, KnownImport} from '../contracts/import_log.ts';
import type {Clock} from '../contracts/platform.ts';

const NOT_READY =
  'Importing is not ready. Send no entries until the server has the import feature.';

/** Imported entry IDs in `main.db`. */
export class SqliteImportIds implements ImportIds {
  private readonly db: Database.Database;
  private readonly clock: Clock;

  constructor(db: Database.Database, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  find(clientIds: readonly string[]): Map<string, KnownImport> {
    void clientIds;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  record(clientId: string, entryHash: string, rowIds: readonly string[]): void {
    void clientId;
    void entryHash;
    void rowIds;
    throw new CrumbError('invalid_input', NOT_READY);
  }
}
