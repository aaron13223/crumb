import {describe, expect, it} from 'vitest';
import {nutrients} from '../../../tests/fixtures/core.ts';
import type {NutrientsInput} from '../../schemas/common.ts';
import type {LogEntry} from '../../schemas/log.ts';
import {withPartial} from '../nutrition/nutrients.ts';
import {topFoods} from './top_foods.ts';
import type {DayData} from './types.ts';

let count = 0;

function entry(
  name: string,
  values: NutrientsInput,
  changes: Partial<LogEntry> = {},
): LogEntry {
  count += 1;
  return {
    id: `entry:test${count}`,
    food_day: '2027-01-01',
    eaten_at: null,
    created_at: '2027-01-01T08:00:00.000Z',
    food_key: null,
    name,
    nutrients: nutrients(values),
    ...changes,
  } as LogEntry;
}

function day(...entries: LogEntry[]): DayData {
  return {food_day: '2027-01-01', status: null, entries, water_ml: null};
}

const fast: DayData = {...day(), status: 'fast'};

describe('topFoods', () => {
  it('adds a partial value, and counts the entry as incomplete', () => {
    const pie = {
      ...entry('Pie', {}),
      nutrients: withPartial(nutrients({kcal: 300}), ['kcal']),
    };
    expect(topFoods('kcal', [day(pie)], 10)).toMatchObject({
      known_total: 300,
      entries_without_value: 1,
      foods: [{amount: 300, entries_without_value: 1}],
    });
  });

  it('joins by key or by name and gives the share of the known total', () => {
    const result = topFoods(
      'protein_g',
      [
        day(
          entry('Dal', {protein_g: 10}, {food_key: 'own:dal1'}),
          entry('Curd, plain', {protein_g: 4}),
        ),
        day(
          entry('Yellow Dal', {protein_g: 5}, {food_key: 'own:dal1'}),
          entry('curd  PLAIN', {protein_g: 2}),
          entry('Curd plain', {}),
          entry('Rice', {protein_g: 3}),
        ),
      ],
      10,
    );
    // The total is 10 + 5 + 4 + 2 + 3 = 24.
    expect(result.known_total).toBe(24);
    expect(result.entries_without_value).toBe(1);
    expect(result.food_count).toBe(3);
    expect(result.foods.map(f => [f.food_key, f.amount, f.share])).toEqual([
      ['own:dal1', 15, 62.5],
      [null, 6, 25],
      [null, 3, 12.5],
    ]);
    expect(result.foods[1]).toMatchObject({
      entries: 3,
      entries_without_value: 1,
    });
  });

  it('keeps a keyed food and an unkeyed food with one name apart', () => {
    const result = topFoods(
      'kcal',
      [
        day(
          entry('Milk', {kcal: 100}, {food_key: 'own:milk1'}),
          entry('Milk', {kcal: 100}),
        ),
      ],
      10,
    );
    expect(result.food_count).toBe(2);
    expect(result.foods.map(f => f.food_key)).toEqual([null, 'own:milk1']);
  });

  it('shows the name of the newest entry, in all input orders', () => {
    const key = {food_key: 'own:tea1'};
    // 09:00 in India is 03:30 UTC, so the entry at 05:00 UTC is newer.
    const older = entry(
      'Old Tea',
      {kcal: 1},
      {
        ...key,
        eaten_at: '2027-01-01T09:00:00+05:30',
      },
    );
    const newer = entry(
      'New Tea',
      {kcal: 1},
      {
        ...key,
        eaten_at: '2027-01-01T05:00:00Z',
      },
    );
    const untimed = entry('No Time Tea', {kcal: 1}, key);
    const lastDay = entry(
      'Last Tea',
      {kcal: 1},
      {
        ...key,
        food_day: '2027-01-02',
      },
    );
    const name = (...list: LogEntry[]) =>
      topFoods('kcal', [day(...list)], 1).foods[0]?.name;
    expect(name(older, newer, untimed)).toBe('New Tea');
    expect(name(untimed, newer, older)).toBe('New Tea');
    expect(name(lastDay, newer)).toBe('Last Tea');
  });

  it('keeps unknown amounts unknown and puts them after zero', () => {
    const result = topFoods(
      'iron_mg',
      [
        day(
          entry('Apple', {}),
          entry('Water Melon', {micros: {iron_mg: 0}}),
          entry('Spinach', {micros: {iron_mg: 2}}),
        ),
      ],
      10,
    );
    expect(result.foods.map(f => [f.name, f.amount, f.share])).toEqual([
      ['Spinach', 2, 100],
      ['Water Melon', 0, 0],
      ['Apple', null, null],
    ]);
  });

  it('gives no share for a total of 0 or an unknown total', () => {
    const zero = topFoods('kcal', [day(entry('Black Coffee', {kcal: 0}))], 10);
    expect(zero.known_total).toBe(0);
    expect(zero.foods[0]).toMatchObject({amount: 0, share: null});
    const unknown = topFoods('kcal', [day(entry('Soup', {})), fast], 10);
    expect(unknown.known_total).toBeNull();
    expect(unknown.foods[0]).toMatchObject({amount: null, share: null});
  });

  it('has a total of 0 for fast days only, and null without days', () => {
    expect(topFoods('kcal', [fast], 10)).toEqual({
      nutrient: 'kcal',
      known_total: 0,
      entries_without_value: 0,
      food_count: 0,
      foods: [],
    });
    expect(topFoods('kcal', [], 10).known_total).toBeNull();
  });

  it('cuts only the list, and orders equal amounts by name', () => {
    const entries = [
      entry('Cherry', {fat_g: 0.1}),
      entry('Banana', {fat_g: 0.2}),
      entry('Cherry', {fat_g: 0.2}),
      entry('Apple', {fat_g: 0.3}),
    ];
    for (const list of [entries, [...entries].reverse()]) {
      const result = topFoods('fat_g', [day(...list)], 2);
      // 0.1 + 0.2 is equal to 0.3 after rounding. The total is 0.8.
      expect(result.known_total).toBe(0.8);
      expect(result.food_count).toBe(3);
      expect(result.foods.map(f => [f.name, f.amount, f.share])).toEqual([
        ['Apple', 0.3, 37.5],
        ['Cherry', 0.3, 37.5],
      ]);
    }
  });
});
