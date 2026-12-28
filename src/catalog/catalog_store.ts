/** @fileoverview Read-only access to the newest catalog file. */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {CatalogStore} from '../core/contracts/catalog.ts';
import {newestVersion} from '../core/db/migrate.ts';

const CHECK_INTERVAL_MS = 1000;

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function readCatalogName(pointer: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(pointer, 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Catalog pointer ${pointer} is not valid JSON.`);
  }
  if (typeof parsed !== 'object' || parsed === null || !('file' in parsed)) {
    throw new Error(`Catalog pointer ${pointer} has no file name.`);
  }
  const file = parsed.file;
  if (
    typeof file !== 'string' ||
    file.trim() === '' ||
    file === '.' ||
    file === '..' ||
    file.includes('\0') ||
    path.basename(file) !== file
  ) {
    throw new Error(`Catalog pointer ${pointer} has a bad file name.`);
  }
  return file;
}

function openCatalog(filePath: string): Database.Database {
  const db = new Database(filePath, {readonly: true, fileMustExist: true});
  try {
    const version = Number(db.pragma('user_version', {simple: true}));
    const newest = newestVersion('catalog');
    if (version < newest) {
      throw new Error(
        `Catalog version ${version} is older than the newest version ${newest}. ` +
          'Run npm run catalog:build to build a new catalog. ' +
          'Then start the server again if necessary.',
      );
    }
    // The build ran integrity_check. Here it would stop the server for seconds.
    const table = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'foods'",
      )
      .get();
    if (table === undefined) {
      throw new Error(`Catalog ${filePath} has no foods table.`);
    }
    db.prepare('SELECT count(*) FROM foods').pluck().get();
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/** A FileCatalogStore follows `current.json` and keeps one read-only handle. */
export class FileCatalogStore implements CatalogStore {
  private readonly dir: string;
  private readonly pointer: string;
  private db: Database.Database | null = null;
  private lastChecked: number | null = null;
  private lastMtime: number | null = null;

  constructor(dir: string) {
    this.dir = path.resolve(dir);
    this.pointer = path.join(this.dir, 'current.json');
  }

  current(): Database.Database | null {
    try {
      const now = Date.now();
      if (
        this.lastChecked === null ||
        now - this.lastChecked >= CHECK_INTERVAL_MS
      ) {
        this.refresh(now, false);
      }
    } catch (error) {
      // Keep the open catalog. Try again when current.json changes.
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`Cannot open the new catalog: ${reason}`);
    }
    return this.db;
  }

  reload(): void {
    this.refresh(Date.now(), true);
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }

  private refresh(now: number, force: boolean): void {
    this.lastChecked = now;
    const stat = fs.statSync(this.pointer, {throwIfNoEntry: false});
    if (stat === undefined) {
      this.lastMtime = null;
      this.db?.close();
      this.db = null;
      return;
    }
    if (!force && stat.mtimeMs === this.lastMtime) return;
    this.lastMtime = stat.mtimeMs;

    const fileName = readCatalogName(this.pointer);
    if (fileName === null) {
      this.lastMtime = null;
      this.db?.close();
      this.db = null;
      return;
    }

    // Open and check the new file before closing the one in use.
    const next = openCatalog(path.join(this.dir, fileName));
    const old = this.db;
    this.db = next;
    old?.close();
  }
}
