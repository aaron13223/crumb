import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import {FixedClock} from '../../../tests/fixtures/core.ts';
import {migrate} from '../db/migrate.ts';
import {fillEntryTimes} from './fill_times.ts';

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  '../../../migrations/main',
);
const STAMP = '2026-12-20T08:00:00.000Z';

/** A database of 0.9.0: the first seven migrations. */
function oldDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  for (const file of fs.readdirSync(MIGRATIONS).sort().slice(0, 7)) {
    db.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
  }
  db.pragma('user_version = 7');
  return db;
}

function addEntry(
  db: Database.Database,
  id: string,
  foodDay: string,
  meal: string,
  eatenAt: string | null,
  deletedAt: string | null = null,
): void {
  db.prepare(
    `INSERT INTO log_entries
       (id, food_day, eaten_at, meal, name, source, created_at, updated_at,
        deleted_at)
     VALUES (?, ?, ?, ?, 'Old Dal', 'stated', ?, ?, ?)`,
  ).run(id, foodDay, eatenAt, meal, STAMP, STAMP, deletedAt);
}

function addWater(
  db: Database.Database,
  id: string,
  foodDay: string,
  deletedAt: string | null = null,
): void {
  db.prepare(
    `INSERT INTO water_entries
       (id, food_day, eaten_at, ml, created_at, updated_at, deleted_at)
     VALUES (?, ?, NULL, 250, ?, ?, ?)`,
  ).run(id, foodDay, STAMP, STAMP, deletedAt);
}

function rows(db: Database.Database, table: string): unknown[] {
  return db
    .prepare(
      `SELECT id, eaten_at, time_assumed, version, updated_at
       FROM ${table} ORDER BY id`,
    )
    .raw()
    .all();
}

const clock = new FixedClock('2026-12-27T09:00:00+05:30');

describe('fillEntryTimes', () => {
  it('leaves no blank time in a 0.9.0 database, also in deleted rows', () => {
    const db = oldDatabase();
    addEntry(db, 'entry:a', '2026-12-26', 'breakfast', null);
    addEntry(db, 'entry:b', '2026-12-26', 'dinner', null, STAMP);
    addEntry(db, 'entry:c', '2026-12-27', 'dinner', null);
    addEntry(db, 'entry:d', '2026-12-26', 'lunch', '2026-12-26T12:10:00+05:30');
    addWater(db, 'water:a', '2026-12-26');
    addWater(db, 'water:b', '2026-12-27', STAMP);
    migrate(db, 'main');

    expect(fillEntryTimes(db, 'Asia/Kolkata', clock)).toBe(5);
    expect(rows(db, 'log_entries')).toEqual([
      ['entry:a', '2026-12-26T08:00:00+05:30', 1, 1, STAMP],
      ['entry:b', '2026-12-26T21:30:00+05:30', 1, 1, STAMP],
      // Today: the usual time is later than now.
      ['entry:c', '2026-12-27T09:00:00+05:30', 1, 1, STAMP],
      ['entry:d', '2026-12-26T12:10:00+05:30', 0, 1, STAMP],
    ]);
    expect(rows(db, 'water_entries')).toEqual([
      ['water:a', '2026-12-26T12:00:00+05:30', 1, 1, STAMP],
      ['water:b', '2026-12-27T09:00:00+05:30', 1, 1, STAMP],
    ]);
    const old = db.prepare('SELECT count(*) FROM entry_versions').pluck();
    expect(old.get()).toBe(0);
    db.close();
  });

  it('changes nothing at a second start', () => {
    const db = oldDatabase();
    addEntry(db, 'entry:a', '2026-12-27', 'dinner', null);
    addWater(db, 'water:a', '2026-12-27');
    migrate(db, 'main');
    fillEntryTimes(db, 'Asia/Kolkata', clock);
    const first = [rows(db, 'log_entries'), rows(db, 'water_entries')];

    const later = new FixedClock('2026-12-29T09:00:00+05:30');
    expect(fillEntryTimes(db, 'Asia/Kolkata', later)).toBe(0);
    expect([rows(db, 'log_entries'), rows(db, 'water_entries')]).toEqual(first);
    db.close();
  });

  it('uses the stored settings and does not fail for a very old day', () => {
    const db = oldDatabase();
    addEntry(db, 'entry:a', '2026-12-26', 'dinner', null);
    addEntry(db, 'entry:b', '0050-01-01', 'dinner', null);
    migrate(db, 'main');
    db.prepare(
      `INSERT INTO settings (id, meal_times_json, day_start, updated_at)
       VALUES (1, ?, '04:00', ?)`,
    ).run(JSON.stringify([{time: '23:00', meal: 'dinner'}]), STAMP);

    fillEntryTimes(db, 'Asia/Kolkata', clock);
    expect(rows(db, 'log_entries')).toEqual([
      // 01:30 is before the day start, so it is on the next date.
      ['entry:a', '2026-12-27T01:30:00+05:30', 1, 1, STAMP],
      ['entry:b', '0050-01-01T12:00:00+00:00', 1, 1, STAMP],
    ]);
    db.close();
  });
});
