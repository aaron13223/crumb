import {describe, expect, it} from 'vitest';
import {FixedClock, memoryMain} from '../../../tests/fixtures/core.ts';
import {SqliteImportIds} from './import_ids.ts';

describe('SqliteImportIds', () => {
  it('finds nothing in an empty store', () => {
    const db = memoryMain();
    try {
      const ids = new SqliteImportIds(db, new FixedClock());
      expect(ids.find([])).toEqual(new Map());
      expect(ids.find(['client-1'])).toEqual(new Map());
    } finally {
      db.close();
    }
  });

  it('records IDs and returns rows in position order', () => {
    const db = memoryMain();
    try {
      const ids = new SqliteImportIds(db, new FixedClock());
      ids.record('client-1', 'hash-1', ['entry:b', 'entry:a']);
      ids.record('client-2', 'hash-2', ['water:c']);
      const found = ids.find(['client-2', 'unknown', 'client-1']);
      expect(found.get('client-1')).toEqual({
        entry_hash: 'hash-1',
        row_ids: ['entry:b', 'entry:a'],
      });
      expect(found.get('client-2')).toEqual({
        entry_hash: 'hash-2',
        row_ids: ['water:c'],
      });
      expect(found.has('unknown')).toBe(false);
      const created = db
        .prepare('SELECT created_at FROM import_ids WHERE client_id = ?')
        .pluck()
        .get('client-1');
      expect(created).toBe('2026-12-27T07:35:00.000Z');
    } finally {
      db.close();
    }
  });

  it('finds 500 IDs in one call', () => {
    const db = memoryMain();
    try {
      const ids = new SqliteImportIds(db, new FixedClock());
      const clientIds = Array.from(
        {length: 500},
        (_value, index) => `client-${index}`,
      );
      db.transaction(() => {
        for (const [index, clientId] of clientIds.entries()) {
          ids.record(clientId, `hash-${index}`, [`entry:row${index}`]);
        }
      })();
      const found = ids.find(clientIds);
      expect(found.size).toBe(500);
      expect(found.get('client-0')?.row_ids).toEqual(['entry:row0']);
      expect(found.get('client-499')?.row_ids).toEqual(['entry:row499']);
    } finally {
      db.close();
    }
  });

  it('rolls back a record when a row fails', () => {
    const db = memoryMain();
    try {
      const ids = new SqliteImportIds(db, new FixedClock());
      expect(() =>
        ids.record('client-1', 'hash-1', ['entry:a', 'own:bad']),
      ).toThrow(/CHECK/);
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
