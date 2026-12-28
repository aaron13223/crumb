import {describe, expect, it} from 'vitest';
import {FixedClock, memoryMain} from '../../../tests/fixtures/core.ts';
import {CrumbError} from '../contracts/errors.ts';
import {SqliteLogService} from './log_service.ts';
import {SqliteRepeatKeys} from './repeat_keys.ts';
import type {NewLogEntry} from '../contracts/log.ts';
import {nutrients} from '../../../tests/fixtures/core.ts';

function sampleEntry(): NewLogEntry {
  return {
    food_day: '2026-12-27',
    eaten_at: '2026-12-27T13:05:00+05:30',
    meal: 'lunch',
    name: 'Dal',
    amount: 1,
    unit: 'katori',
    grams: 150,
    nutrients: nutrients({kcal: 100}),
    food_key: 'demo:2',
    source: 'catalog',
    exact_words: 'dal',
    flags: [],
  };
}

function codeOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof CrumbError ? error.code : undefined;
  }
  return undefined;
}

describe('SqliteRepeatKeys.run', () => {
  it('runs every time with no key and rolls back an error in one transaction', () => {
    const db = memoryMain();
    const repeat = new SqliteRepeatKeys(db, new FixedClock());
    let calls = 0;
    expect(repeat.run(undefined, {a: 1}, () => ++calls)).toBe(1);
    expect(repeat.run(undefined, {a: 1}, () => ++calls)).toBe(2);
    expect(() =>
      repeat.run(undefined, {a: 1}, () => {
        db.prepare(
          `INSERT INTO repeat_keys (key, request_hash, answer_json, created_at)
           VALUES ('inside', 'x', '{}', '2026-12-27T00:00:00.000Z')`,
        ).run();
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(db.prepare('SELECT count(*) FROM repeat_keys').pluck().get()).toBe(
      0,
    );
  });

  it('returns the first answer for the same key and request, ignoring JSON key order', () => {
    const db = memoryMain();
    const repeat = new SqliteRepeatKeys(db, new FixedClock());
    let calls = 0;
    const first = repeat.run('k1', {b: 2, a: {y: 1, x: 2}}, () => ({
      answer: ++calls,
    }));
    const second = repeat.run('k1', {a: {x: 2, y: 1}, b: 2}, () => ({
      answer: ++calls,
    }));
    expect(first).toEqual({answer: 1});
    expect(second).toEqual({answer: 1});
    expect(calls).toBe(1);
    const row = db
      .prepare('SELECT answer_json FROM repeat_keys WHERE key = ?')
      .get('k1') as {answer_json: string};
    expect(JSON.parse(row.answer_json)).toEqual({answer: 1});
  });

  it('throws repeat_conflict for the same key with other content', () => {
    const repeat = new SqliteRepeatKeys(memoryMain(), new FixedClock());
    let calls = 0;
    repeat.run('k1', {a: 1}, () => ++calls);
    expect(codeOf(() => repeat.run('k1', {a: 2}, () => ++calls))).toBe(
      'repeat_conflict',
    );
    expect(calls).toBe(1);
  });

  it('keeps a key for 24 hours and frees and deletes it after that', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const repeat = new SqliteRepeatKeys(db, clock);
    let calls = 0;
    expect(repeat.run('k1', {a: 1}, () => ++calls)).toBe(1);

    clock.set('2026-12-28T13:04:00+05:30');
    expect(repeat.run('k1', {a: 1}, () => ++calls)).toBe(1);
    expect(calls).toBe(1);

    clock.set('2026-12-28T13:05:00+05:30');
    expect(repeat.run('k1', {a: 2}, () => ++calls)).toBe(2);
    expect(calls).toBe(2);
    expect(db.prepare('SELECT count(*) FROM repeat_keys').pluck().get()).toBe(
      1,
    );
  });

  it('deletes expired keys when another key is used', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const repeat = new SqliteRepeatKeys(db, clock);
    repeat.run('old', {a: 1}, () => 1);
    clock.set('2026-12-28T13:06:00+05:30');
    repeat.run('new', {a: 2}, () => 2);
    const keys = db
      .prepare('SELECT key FROM repeat_keys ORDER BY key')
      .pluck()
      .all();
    expect(keys).toEqual(['new']);
  });

  it('rolls back writes made by an action that throws, including nested transactions', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const repeat = new SqliteRepeatKeys(db, clock);
    const log = new SqliteLogService(db, clock);
    expect(() =>
      repeat.run('k1', {a: 1}, () => {
        log.add([sampleEntry()]);
        throw new Error('after write');
      }),
    ).toThrow('after write');
    expect(db.prepare('SELECT count(*) FROM log_entries').pluck().get()).toBe(
      0,
    );
    expect(db.prepare('SELECT count(*) FROM repeat_keys').pluck().get()).toBe(
      0,
    );
  });

  it('deletes an expired key even when the new action throws', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const repeat = new SqliteRepeatKeys(db, clock);
    repeat.run('k1', {a: 1}, () => 1);
    clock.set('2026-12-28T13:06:00+05:30');
    expect(() =>
      repeat.run('k1', {a: 2}, () => {
        throw new Error('failed');
      }),
    ).toThrow('failed');
    expect(db.prepare('SELECT count(*) FROM repeat_keys').pluck().get()).toBe(
      0,
    );
  });

  it('rolls back direct writes with no key when the action throws', () => {
    const db = memoryMain();
    const repeat = new SqliteRepeatKeys(db, new FixedClock());
    expect(() =>
      repeat.run(undefined, {a: 1}, () => {
        db.prepare(
          `INSERT INTO repeat_keys (key, request_hash, answer_json, created_at)
           VALUES ('inside', 'x', '{}', '2026-12-27T00:00:00.000Z')`,
        ).run();
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(db.prepare('SELECT count(*) FROM repeat_keys').pluck().get()).toBe(
      0,
    );
  });
});
