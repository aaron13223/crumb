import type Database from 'better-sqlite3';
import {describe, expect, it} from 'vitest';
import {FIXED_NOW, FixedClock, memoryMain} from '../../tests/fixtures/core.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import {importLearned} from './import_learned.ts';

interface LearnedRow {
  readonly words: string;
  readonly food_key: string;
  readonly amount: number | null;
  readonly unit: string | null;
  readonly corrected: number;
  readonly uses: number;
  readonly updated_at: string;
}

function learnedRows(db: Database.Database): LearnedRow[] {
  return db
    .prepare(
      `SELECT words, food_key, amount, unit, corrected, uses, updated_at
       FROM learned_names ORDER BY words`,
    )
    .all() as LearnedRow[];
}

describe('importLearned', () => {
  it('imports normalized names with their food id, amount, unit and uses', () => {
    const db = memoryMain();
    const fixed = new Date(FIXED_NOW).toISOString();
    const json = JSON.stringify({
      '  Dal   Tadka ': [
        {
          corrected: true,
          count: 3,
          food_key: 'demo:29',
          last_used: '2025-01-02T03:04:05.000Z',
          measure: 'grams',
          quantity: 45,
        },
      ],
      Chai: [{corrected: false, count: 2, food_key: 'demo:21'}],
    });

    const report = importLearned({db, json, clock: new FixedClock()});
    expect(report).toEqual({added: 2, updated: 0, skipped: 0});
    expect(learnedRows(db)).toEqual([
      {
        words: 'chai',
        food_key: 'demo:21',
        amount: null,
        unit: null,
        corrected: 0,
        uses: 2,
        updated_at: fixed,
      },
      {
        words: 'dal tadka',
        food_key: 'demo:29',
        amount: 45,
        unit: 'grams',
        corrected: 1,
        uses: 3,
        updated_at: '2025-01-02T03:04:05.000Z',
      },
    ]);
  });

  it('skips multi-food keys, keys over six words, own ids and malformed entries', () => {
    const db = memoryMain();
    const good = {
      corrected: true,
      count: 1,
      food_key: 'demo:1',
      measure: 'grams',
      quantity: 10,
    };
    const json = JSON.stringify({
      'dal and rice': [good, {...good, food_key: 'demo:2'}],
      'one two three four five six seven': [good],
      'exactly six words in this key': [good],
      'my own food': [{...good, food_key: 'entry:1'}],
      'bad id': [{...good, food_key: 'abc'}],
      'empty list': [],
      'not an array': good,
      'bad entry': ['not an object'],
      'bad quantity': [{...good, quantity: -1}],
      'bad corrected': [{...good, corrected: 'yes'}],
    });

    const report = importLearned({db, json, clock: new FixedClock()});
    expect(report.added).toBe(1);
    expect(report.updated).toBe(0);
    expect(report.skipped).toBe(9);
    expect(learnedRows(db).map(row => row.words)).toEqual([
      'exactly six words in this key',
    ]);
  });

  it('updates an existing learned name instead of adding a duplicate', () => {
    const db = memoryMain();
    const first = JSON.stringify({
      Dal: [{corrected: false, count: 1, food_key: 'demo:29', quantity: 10}],
    });
    const second = JSON.stringify({
      'dal ': [{corrected: true, count: 5, food_key: 'demo:30', quantity: 20}],
    });
    importLearned({db, json: first, clock: new FixedClock()});
    const report = importLearned({
      db,
      json: second,
      clock: new FixedClock(),
    });
    expect(report).toEqual({added: 0, updated: 1, skipped: 0});
    expect(learnedRows(db)).toEqual([
      {
        words: 'dal',
        food_key: 'demo:30',
        amount: 20,
        unit: null,
        corrected: 1,
        uses: 5,
        updated_at: new Date(FIXED_NOW).toISOString(),
      },
    ]);
  });

  it('rolls back all names when a database write fails', () => {
    const db = memoryMain();
    db.exec(`
      CREATE TRIGGER fail_learned BEFORE INSERT ON learned_names
      WHEN NEW.words = 'boom' BEGIN SELECT RAISE(ABORT, 'boom'); END;
    `);
    const json = JSON.stringify({
      first: [{corrected: true, count: 1, food_key: 'demo:1'}],
      boom: [{corrected: true, count: 1, food_key: 'demo:2'}],
    });
    expect(() => importLearned({db, json, clock: new FixedClock()})).toThrow(
      /boom/,
    );
    expect(learnedRows(db)).toHaveLength(0);
  });

  it('rejects invalid JSON and a non-object top level', () => {
    const db = memoryMain();
    expect(() =>
      importLearned({db, json: '{bad', clock: new FixedClock()}),
    ).toThrow(CrumbError);
    expect(() =>
      importLearned({db, json: '[]', clock: new FixedClock()}),
    ).toThrow(/must be an object/);
    expect(learnedRows(db)).toHaveLength(0);
  });
});
