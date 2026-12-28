/** @fileoverview Permits one catalog build at a time in a folder. */
import path from 'node:path';
import Database from 'better-sqlite3';

const LOCK_FILE = '.build.lock';

/** A lock that a build holds until `release`. */
export interface BuildLock {
  /** Ends the lock transaction and closes the lock file. Safe to call two times. */
  release(): void;
}

function isBusy(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith('SQLITE_BUSY')
  );
}

/**
 * Takes the lock of the catalog folder. Throws when a different build has it.
 * The system releases the lock when the process stops.
 */
export function takeBuildLock(dir: string): BuildLock {
  const file = path.join(dir, LOCK_FILE);
  const db = new Database(file, {timeout: 0});
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if (isBusy(error)) {
      throw new Error('A catalog build is running. Try again later.');
    }
    throw error;
  }
  let released = false;
  return {
    release(): void {
      if (released) return;
      released = true;
      try {
        if (db.inTransaction) db.exec('ROLLBACK');
      } finally {
        db.close();
      }
    },
  };
}
