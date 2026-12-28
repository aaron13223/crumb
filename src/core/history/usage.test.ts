import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import {memoryMain} from '../../../tests/fixtures/core.ts';
import {SqliteUsage} from './usage.ts';

let sequence = 0;

interface EntryOptions {
  readonly foodKey?: string | null;
  readonly loggedFrom?: string | null;
  readonly logGroup?: string | null;
  readonly foodDay?: string;
  readonly eatenAt?: string | null;
  readonly deletedAt?: string | null;
}

function addEntry(db: Database.Database, options: EntryOptions = {}): void {
  sequence++;
  db.prepare(
    `INSERT INTO log_entries
       (id, food_day, eaten_at, meal, name, source, food_key, logged_from,
        log_group, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, 'lunch', 'Test', 'test', ?, ?, ?, ?, ?, ?)`,
  ).run(
    `entry:usage${String(sequence).padStart(6, '0')}`,
    options.foodDay ?? '2026-12-27',
    options.eatenAt ?? null,
    options.foodKey ?? null,
    options.loggedFrom ?? null,
    options.logGroup ?? null,
    '2026-12-27T00:00:00.000Z',
    '2026-12-27T00:00:00.000Z',
    options.deletedAt ?? null,
  );
}

describe('SqliteUsage foods and recipes', () => {
  it('counts each log group once and counts a row without a group', () => {
    const db = memoryMain();
    addEntry(db, {foodKey: 'own:testfood01', logGroup: 'group:g1'});
    addEntry(db, {foodKey: 'own:testfood01', logGroup: 'group:g1'});
    addEntry(db, {foodKey: 'own:testfood01', logGroup: 'group:g2'});
    addEntry(db, {foodKey: 'own:testfood01'});
    addEntry(db, {foodKey: 'recipe:test00001', logGroup: 'group:g3'});
    addEntry(db, {foodKey: 'recipe:test00001', logGroup: 'group:g3'});
    const usage = new SqliteUsage(db);
    const counts = usage.forFoods([
      'own:testfood01',
      'recipe:test00001',
      'recipe:missing001',
    ]);
    expect(counts.get('own:testfood01')).toEqual({
      times_logged: 3,
      last_logged: '2026-12-27',
    });
    expect(counts.get('recipe:test00001')).toEqual({
      times_logged: 1,
      last_logged: '2026-12-27',
    });
    expect(counts.get('recipe:missing001')).toEqual({
      times_logged: 0,
      last_logged: null,
    });
  });

  it('counts only live rows with the own key itself', () => {
    const db = memoryMain();
    addEntry(db, {foodKey: 'own:testfood01', logGroup: 'group:a'});
    addEntry(db, {
      foodKey: 'own:testfood01',
      logGroup: 'group:b',
      deletedAt: '2026-12-27T01:00:00.000Z',
    });
    addEntry(db, {foodKey: 'demo:1', logGroup: 'group:c'});
    const counts = new SqliteUsage(db).forFoods(['own:testfood01']);
    expect(counts.get('own:testfood01')).toEqual({
      times_logged: 1,
      last_logged: '2026-12-27',
    });
  });

  it('uses one query for many IDs and returns every requested ID', () => {
    const db = memoryMain();
    for (let index = 0; index < 200; index++) {
      addEntry(db, {
        foodKey: `own:food${String(index).padStart(6, '0')}`,
        logGroup: `group:g${index}`,
      });
    }
    const original = db.prepare.bind(db);
    let queries = 0;
    Object.defineProperty(db, 'prepare', {
      value: (sql: string) => {
        queries++;
        return original(sql);
      },
    });
    const ids = Array.from(
      {length: 200},
      (unused, index) => `own:food${String(index).padStart(6, '0')}`,
    );
    const counts = new SqliteUsage(db).forFoods(ids);
    expect(queries).toBe(1);
    expect(counts.size).toBe(200);
    expect(counts.get('own:food000199')?.times_logged).toBe(1);
  });

  it('returns an empty map without a query for an empty ID list', () => {
    const db = memoryMain();
    const original = db.prepare.bind(db);
    let queries = 0;
    Object.defineProperty(db, 'prepare', {
      value: (sql: string) => {
        queries++;
        return original(sql);
      },
    });
    expect(new SqliteUsage(db).forFoods([]).size).toBe(0);
    expect(queries).toBe(0);
  });
});

describe('SqliteUsage latest log', () => {
  it('compares real instants when offsets are different', () => {
    const db = memoryMain();
    addEntry(db, {
      foodKey: 'own:testfood01',
      foodDay: '2026-12-27',
      eatenAt: '2026-12-27T10:00:00+05:30',
    });
    addEntry(db, {
      foodKey: 'own:testfood01',
      foodDay: '2026-12-27',
      eatenAt: '2026-12-27T06:00:00Z',
    });
    const count = new SqliteUsage(db)
      .forFoods(['own:testfood01'])
      .get('own:testfood01');
    expect(count?.last_logged).toBe('2026-12-27T06:00:00Z');
  });

  it('returns the food day when no entry has a time', () => {
    const db = memoryMain();
    addEntry(db, {foodKey: 'own:testfood01', foodDay: '2026-12-20'});
    addEntry(db, {foodKey: 'own:testfood01', foodDay: '2026-12-25'});
    const count = new SqliteUsage(db)
      .forFoods(['own:testfood01'])
      .get('own:testfood01');
    expect(count?.last_logged).toBe('2026-12-25');
  });

  it('lets a timed entry win on the same food day', () => {
    const db = memoryMain();
    addEntry(db, {foodKey: 'own:testfood01', foodDay: '2026-12-27'});
    addEntry(db, {
      foodKey: 'own:testfood01',
      foodDay: '2026-12-27',
      eatenAt: '2026-12-27T08:00:00+05:30',
    });
    const count = new SqliteUsage(db)
      .forFoods(['own:testfood01'])
      .get('own:testfood01');
    expect(count?.last_logged).toBe('2026-12-27T08:00:00+05:30');
  });

  it('uses the food day first when a timed and an untimed entry differ', () => {
    const db = memoryMain();
    addEntry(db, {
      foodKey: 'own:testfood01',
      foodDay: '2026-12-26',
      eatenAt: '2026-12-26T23:00:00+05:30',
    });
    addEntry(db, {foodKey: 'own:testfood01', foodDay: '2026-12-27'});
    const count = new SqliteUsage(db)
      .forFoods(['own:testfood01'])
      .get('own:testfood01');
    expect(count?.last_logged).toBe('2026-12-27');
  });

  it('ignores a deleted newer entry for both the count and the latest log', () => {
    const db = memoryMain();
    addEntry(db, {
      foodKey: 'own:testfood01',
      foodDay: '2026-12-20',
      eatenAt: '2026-12-20T08:00:00Z',
    });
    addEntry(db, {
      foodKey: 'own:testfood01',
      foodDay: '2026-12-27',
      eatenAt: '2026-12-27T08:00:00Z',
      deletedAt: '2026-12-27T09:00:00.000Z',
    });
    const count = new SqliteUsage(db)
      .forFoods(['own:testfood01'])
      .get('own:testfood01');
    expect(count).toEqual({
      times_logged: 1,
      last_logged: '2026-12-20T08:00:00Z',
    });
  });
});

describe('SqliteUsage saved meals', () => {
  it('matches logged_from and ignores food_key and older rows', () => {
    const db = memoryMain();
    addEntry(db, {
      foodKey: 'own:testfood01',
      loggedFrom: 'meal:testmeal01',
      logGroup: 'group:g1',
    });
    addEntry(db, {
      foodKey: 'own:other00001',
      loggedFrom: 'meal:testmeal01',
      logGroup: 'group:g1',
    });
    addEntry(db, {foodKey: 'meal:testmeal01'});
    addEntry(db, {loggedFrom: 'meal:testmeal01'});
    addEntry(db, {
      loggedFrom: 'meal:testmeal01',
      logGroup: 'group:g2',
      deletedAt: '2026-12-27T09:00:00.000Z',
    });
    const count = new SqliteUsage(db)
      .forMeals(['meal:testmeal01'])
      .get('meal:testmeal01');
    expect(count).toEqual({
      times_logged: 2,
      last_logged: '2026-12-27',
    });
  });

  it('returns zero and null for a saved meal that was never logged', () => {
    const db = memoryMain();
    const counts = new SqliteUsage(db).forMeals(['meal:testmeal01']);
    expect(counts.get('meal:testmeal01')).toEqual({
      times_logged: 0,
      last_logged: null,
    });
  });
});
