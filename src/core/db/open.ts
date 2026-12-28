/** @fileoverview Opens a database with the correct settings for each one. */
import fs from 'node:fs';
import Database from 'better-sqlite3';
import {migrate} from './migrate.ts';

/**
 * Opens a read and write database, creates it if it is missing, and migrates
 * it. Only the owner can read the file. SQLite gives its WAL files the same
 * mode. `:memory:` works, for tests.
 */
export function openDatabase(
  file: string,
  name: 'main' | 'restaurants',
): Database.Database {
  const db = new Database(file);
  if (file !== ':memory:') fs.chmodSync(file, 0o600);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db, name);
  return db;
}
