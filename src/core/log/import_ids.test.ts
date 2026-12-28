import {describe, expect, it} from 'vitest';
import {FixedClock, memoryMain} from '../../../tests/fixtures/core.ts';
import {CrumbError} from '../contracts/errors.ts';
import {SqliteImportIds} from './import_ids.ts';

function errorOf(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return null;
}

describe('SqliteImportIds', () => {
  it('reports find and record as not ready and writes nothing', () => {
    const db = memoryMain();
    try {
      const ids = new SqliteImportIds(db, new FixedClock());
      const actions = [
        () => ids.find([]),
        () => ids.find(['client-1']),
        () => ids.record('client-1', 'hash', ['entry:abc']),
      ];
      for (const action of actions) {
        const error = errorOf(action);
        expect(error).toBeInstanceOf(CrumbError);
        expect((error as CrumbError).code).toBe('invalid_input');
        expect((error as CrumbError).message).toMatch(/not ready/);
      }
      expect(db.prepare('SELECT count(*) FROM import_ids').pluck().get()).toBe(
        0,
      );
      expect(db.prepare('SELECT count(*) FROM import_rows').pluck().get()).toBe(
        0,
      );
    } finally {
      db.close();
    }
  });
});
