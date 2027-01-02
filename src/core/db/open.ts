/** @fileoverview Opens a database with the correct settings for each one. */
import fs from 'node:fs';
import Database from 'better-sqlite3';
import {migrate, newestVersion} from './migrate.ts';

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

/**
 * Opens an existing database to read it. It runs no migration and changes no
 * data. SQLite can make its WAL files next to the database. The schema must be
 * the one that this Crumb knows.
 */
export function openReadOnlyDatabase(
  file: string,
  name: 'main' | 'restaurants',
): Database.Database {
  const db = new Database(file, {readonly: true, fileMustExist: true});
  try {
    db.pragma('busy_timeout = 5000');
    const version = Number(db.pragma('user_version', {simple: true}));
    const newest = newestVersion(name);
    if (version !== newest) {
      const advice =
        version < newest
          ? 'Start the Crumb server one time to update it.'
          : 'Update Crumb to read it.';
      throw new Error(
        `${name}.db has version ${version}, but this Crumb reads version ${newest}. ${advice}`,
      );
    }
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
