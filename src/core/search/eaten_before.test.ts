import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import {memoryMain} from '../../../tests/fixtures/core.ts';
import {SqliteEatenBefore} from './eaten_before.ts';

let sequence = 0;

function addEntry(
  db: Database.Database,
  foodKey: string | null,
  day: string,
  eatenAt: string | null,
  deletedAt: string | null = null,
): void {
  sequence++;
  db.prepare(
    `INSERT INTO log_entries
       (id, food_day, eaten_at, meal, name, source, food_key,
        created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, 'lunch', 'Test', 'search', ?, ?, ?, ?)`,
  ).run(
    `entry:test${sequence}`,
    day,
    eatenAt,
    foodKey,
    '2026-12-27T00:00:00.000Z',
    '2026-12-27T00:00:00.000Z',
    deletedAt,
  );
}

describe('SqliteEatenBefore', () => {
  it('counts live entries and returns the latest time', () => {
    const db = memoryMain();
    addEntry(db, 'demo:1', '2026-12-20', '2026-12-20T13:00:00+05:30');
    addEntry(db, 'demo:1', '2026-12-25', null);
    const eaten = new SqliteEatenBefore(db);
    expect(eaten.get(['demo:1'])).toEqual({
      uses: 2,
      last_eaten_at: '2026-12-25',
    });
  });

  it('ignores deleted entries, null food keys and other foods', () => {
    const db = memoryMain();
    addEntry(db, 'demo:2', '2026-12-21', '2026-12-21T08:00:00+05:30');
    addEntry(
      db,
      'demo:2',
      '2026-12-27',
      '2026-12-27T08:00:00+05:30',
      '2026-12-27T09:00:00.000Z',
    );
    addEntry(db, null, '2026-12-27', '2026-12-27T10:00:00+05:30');
    const eaten = new SqliteEatenBefore(db);
    expect(eaten.get(['demo:2'])).toEqual({
      uses: 1,
      last_eaten_at: '2026-12-21T08:00:00+05:30',
    });
    expect(eaten.get(['demo:99'])).toBeNull();
    expect(eaten.get(['demo:99', 'demo:1'])).toEqual(eaten.get(['demo:1']));
    expect(eaten.get([])).toBeNull();
  });

  it('returns null when every entry was deleted', () => {
    const db = memoryMain();
    addEntry(
      db,
      'demo:3',
      '2026-12-22',
      '2026-12-22T08:00:00+05:30',
      '2026-12-23T08:00:00.000Z',
    );
    expect(new SqliteEatenBefore(db).get(['demo:3'])).toBeNull();
  });
});

describe('SqliteEatenBefore batches', () => {
  it('gives the same answers as the single lookups', () => {
    const db = memoryMain();
    addEntry(db, 'demo:1', '2026-12-20', '2026-12-20T13:00:00+05:30');
    addEntry(db, 'demo:2', '2026-12-21', null);
    addEntry(db, 'demo:2', '2026-12-25', '2026-12-25T09:00:00+05:30');
    const eaten = new SqliteEatenBefore(db);
    const lists = [['demo:1'], ['demo:1', 'demo:2'], ['demo:99'], []];
    expect(eaten.getMany(lists)).toEqual(lists.map(keys => eaten.get(keys)));
  });
});
