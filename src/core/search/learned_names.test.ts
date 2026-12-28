import {describe, expect, it} from 'vitest';
import {FixedClock, memoryMain} from '../../../tests/fixtures/core.ts';
import {CrumbError} from '../contracts/errors.ts';
import {SqliteLearnedNames} from './learned_names.ts';

describe('SqliteLearnedNames', () => {
  it('stores normalized words and null amount and unit', () => {
    const db = memoryMain();
    const names = new SqliteLearnedNames(db, new FixedClock());
    expect(names.get('my usual')).toBeNull();
    names.learn({
      words: '  My   Usual!! ',
      food_key: 'demo:1',
      amount: null,
      unit: null,
      corrected: false,
    });
    expect(names.get('MY USUAL')).toEqual({
      words: 'my usual',
      food_key: 'demo:1',
      amount: null,
      unit: null,
      corrected: false,
      uses: 1,
    });
  });

  it('adds one use and replaces an uncorrected name', () => {
    const db = memoryMain();
    const names = new SqliteLearnedNames(db, new FixedClock());
    names.learn({
      words: 'dal',
      food_key: 'demo:1',
      amount: 1,
      unit: 'katori',
      corrected: false,
    });
    names.learn({
      words: 'Dal',
      food_key: 'demo:2',
      amount: 2,
      unit: 'bowl',
      corrected: false,
    });
    expect(names.get('dal')).toEqual({
      words: 'dal',
      food_key: 'demo:2',
      amount: 2,
      unit: 'bowl',
      corrected: false,
      uses: 2,
    });
  });

  it('never replaces a corrected name with an uncorrected one', () => {
    const db = memoryMain();
    const names = new SqliteLearnedNames(db, new FixedClock());
    names.learn({
      words: 'dal',
      food_key: 'demo:1',
      amount: 1,
      unit: 'katori',
      corrected: false,
    });
    names.learn({
      words: 'dal',
      food_key: 'demo:2',
      amount: 2,
      unit: 'bowl',
      corrected: true,
    });
    names.learn({
      words: 'dal',
      food_key: 'demo:3',
      amount: 3,
      unit: 'plate',
      corrected: false,
    });
    expect(names.get('dal')).toEqual({
      words: 'dal',
      food_key: 'demo:2',
      amount: 2,
      unit: 'bowl',
      corrected: true,
      uses: 3,
    });
    names.learn({
      words: 'dal',
      food_key: 'demo:4',
      amount: 4,
      unit: 'cup',
      corrected: true,
    });
    expect(names.get('dal')).toMatchObject({
      food_key: 'demo:4',
      amount: 4,
      unit: 'cup',
      corrected: true,
      uses: 4,
    });
  });

  it('lists names and uses the clock for updated_at', () => {
    const clock = new FixedClock('2026-12-27T13:05:00+05:30');
    const db = memoryMain();
    const names = new SqliteLearnedNames(db, clock);
    names.learn({
      words: 'dahi',
      food_key: 'demo:9',
      amount: null,
      unit: null,
      corrected: false,
    });
    names.learn({
      words: 'banana',
      food_key: 'demo:16',
      amount: 1,
      unit: 'medium',
      corrected: true,
    });
    expect(names.list().map(item => item.words)).toEqual(['banana', 'dahi']);
    const updated = db
      .prepare('SELECT updated_at FROM learned_names WHERE words = ?')
      .pluck()
      .get('dahi');
    expect(updated).toBe('2026-12-27T07:35:00.000Z');
  });

  it('rejects words that normalize to nothing', () => {
    const names = new SqliteLearnedNames(memoryMain(), new FixedClock());
    expect(() =>
      names.learn({
        words: '...',
        food_key: 'demo:1',
        amount: null,
        unit: null,
        corrected: false,
      }),
    ).toThrow(CrumbError);
    try {
      names.learn({
        words: '   ',
        food_key: 'demo:1',
        amount: null,
        unit: null,
        corrected: false,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(CrumbError);
      expect((error as CrumbError).code).toBe('invalid_input');
      expect((error as CrumbError).message).toMatch(/word/);
    }
  });
});
