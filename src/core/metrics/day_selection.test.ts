import {describe, expect, it} from 'vitest';
import type {Meal} from '../../schemas/common.ts';
import type {DayStatus, LogEntry} from '../../schemas/log.ts';
import {selectDays} from './day_selection.ts';
import type {DayData} from './types.ts';

const TODAY = '2026-12-10';

function day(
  foodDay: string,
  meals: Meal[],
  status: DayStatus | null = null,
  water: number | null = null,
): DayData {
  return {
    food_day: foodDay,
    status,
    entries: meals.map(meal => ({meal}) as LogEntry),
    water_ml: water,
  };
}

describe('selectDays', () => {
  it('gives each day that does not count one reason, in date order', () => {
    const result = selectDays({from: '2026-12-07', to: '2026-12-11'}, TODAY, [
      day('2026-12-11', ['lunch'], 'incomplete'),
      day(TODAY, ['lunch'], 'incomplete'),
      day('2026-12-08', ['lunch'], 'incomplete', 500),
    ]);
    expect(result.left_out).toEqual([
      {food_day: '2026-12-07', reason: 'no_food'},
      {food_day: '2026-12-08', reason: 'incomplete'},
      {food_day: '2026-12-09', reason: 'no_food'},
      {food_day: '2026-12-10', reason: 'today'},
      {food_day: '2026-12-11', reason: 'future'},
    ]);
    expect(result.food_days).toEqual([]);
    expect(result.water_days).toEqual([]);
  });

  it('counts a fast day without food, but not an empty complete day', () => {
    const result = selectDays({from: '2026-12-01', to: '2026-12-02'}, TODAY, [
      day('2026-12-01', [], 'fast'),
      day('2026-12-02', []),
    ]);
    expect(result.food_days.map(d => d.food_day)).toEqual(['2026-12-01']);
    expect(result.left_out).toEqual([
      {food_day: '2026-12-02', reason: 'no_food'},
    ]);
    expect(result.check_days).toEqual([]);
  });

  it('counts water without food, also 0 ml', () => {
    const result = selectDays({from: '2026-12-01', to: '2026-12-02'}, TODAY, [
      day('2026-12-02', ['lunch']),
      day('2026-12-01', [], null, 0),
    ]);
    expect(result.water_days.map(d => d.food_day)).toEqual(['2026-12-01']);
    expect(result.food_days.map(d => d.food_day)).toEqual(['2026-12-02']);
    expect(result.left_out).toEqual([
      {food_day: '2026-12-01', reason: 'no_food'},
    ]);
  });

  it('lists a day with one meal and no status, and ignores other days', () => {
    const result = selectDays({from: '2026-12-01', to: '2026-12-03'}, TODAY, [
      day('2026-11-30', ['lunch']),
      day('2026-12-01', ['lunch', 'lunch']),
      day('2026-12-02', ['lunch', 'dinner']),
      day('2026-12-03', ['dinner'], 'complete'),
    ]);
    expect(result.food_days).toHaveLength(3);
    expect(result.check_days).toEqual(['2026-12-01']);
  });
});
