import {describe, expect, it} from 'vitest';
import {FixedClock} from '../../../tests/fixtures/core.ts';
import {ClockDayRules, mealForHour} from './day_rules.ts';

const clock = new FixedClock();
const rules = new ClockDayRules(clock, 'Asia/Kolkata');

describe('ClockDayRules', () => {
  it('assumes now, today and the meal', () => {
    expect(rules.resolve({})).toEqual({
      food_day: '2026-12-27',
      eaten_at: '2026-12-27T13:05:00+05:30',
      meal: 'lunch',
      assumed: ['food_day', 'eaten_at', 'meal'],
    });
  });

  it('keeps a sent food day for an entry at 01:30', () => {
    const when = rules.resolve({
      food_day: '2026-12-26',
      eaten_at: '2026-12-27T01:30:00+05:30',
      meal: 'dinner',
    });
    expect(when.food_day).toBe('2026-12-26');
    expect(when.assumed).toEqual([]);
  });

  it('uses the local date and hour of a time with another offset', () => {
    const when = rules.resolve({eaten_at: '2026-12-26T20:00:00Z'});
    expect(when.food_day).toBe('2026-12-27');
    expect(when.eaten_at).toBe('2026-12-26T20:00:00Z');
    expect(when.meal).toBe('snack');
  });

  it('leaves the time blank for another day and then needs a meal', () => {
    expect(rules.resolve({food_day: '2026-12-20', meal: 'lunch'})).toEqual({
      food_day: '2026-12-20',
      eaten_at: null,
      meal: 'lunch',
      assumed: [],
    });
    expect(() => rules.resolve({food_day: '2026-12-20'})).toThrow(/Send meal/);
  });
});

it('uses the hours of day.py', () => {
  const meals = [4, 5, 10, 11, 15, 16, 18, 19, 23, 0].map(mealForHour);
  expect(meals.map(m => m[0]).join('')).toBe('sbbllssdds');
});
