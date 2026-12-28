/** @fileoverview Runs the plain SQL migrations of one database. */
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';

/** The databases that have migrations. */
export type DatabaseName = 'main' | 'restaurants' | 'catalog';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../../migrations');

function migrationFiles(name: DatabaseName): string[] {
  const dir = path.join(MIGRATIONS_DIR, name);
  return fs
    .readdirSync(dir)
    .filter(file => /^\d{3}_\w+\.sql$/.test(file))
    .sort();
}

/**
 * Gives the version of the newest migration of `name`. This is the version of a
 * database after `migrate` completes.
 */
export function newestVersion(name: DatabaseName): number {
  const files = migrationFiles(name);
  const newest = files.at(-1);
  return newest === undefined ? 0 : Number(newest.slice(0, 3));
}

/**
 * Applies each `NNN_name.sql` file that is newer than `user_version`, in its
 * own transaction. Returns the number of files applied.
 */
export function migrate(db: Database.Database, name: DatabaseName): number {
  const dir = path.join(MIGRATIONS_DIR, name);
  const files = migrationFiles(name);
  const current = Number(db.pragma('user_version', {simple: true}));
  const newest = newestVersion(name);
  if (current > newest) {
    throw new Error(
      `${name}.db has version ${current}, but this Crumb knows only ${newest}.`,
    );
  }
  let applied = 0;
  files.forEach((file, index) => {
    const version = Number(file.slice(0, 3));
    if (version !== index + 1) {
      throw new Error(`Migration ${name}/${file} is out of order.`);
    }
    if (version <= current) return;
    db.transaction(() => {
      db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
      db.pragma(`user_version = ${version}`);
    })();
    applied++;
  });
  return applied;
}
