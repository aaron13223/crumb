import {describe, expect, it} from 'vitest';
import {nutrients} from '../../../tests/fixtures/core.ts';
import type {NutrientsInput} from '../../schemas/common.ts';
import type {LogEntry} from '../../schemas/log.ts';
import type {MetricName} from '../../schemas/metrics.ts';
import {withPartial} from '../nutrition/nutrients.ts';
import {nutrientDays} from './coverage.ts';
import {describeValues} from './statistics.ts';
import type {DayData} from './types.ts';

function day(values: NutrientsInput[], water: number | null = null): DayData {
  return {
    food_day: '2026-12-01',
    status: null,
    entries: values.map(v => ({nutrients: nutrients(v)}) as LogEntry),
    water_ml: water,
  };
}

function value(nutrient: MetricName, values: NutrientsInput[]) {
  return nutrientDays({food_days: [day(values)], water_days: []}, nutrient)[0];
}

/** `count` equal entries. */
function many(count: number, values: NutrientsInput): NutrientsInput[] {
  return Array.from({length: count}, () => values);
}

describe('nutrientDays', () => {
  it('sums the known values and counts the missing ones', () => {
    expect(
      value('protein_g', [
        {kcal: 100, protein_g: 0.1},
        {kcal: 900, protein_g: 0.2},
        {kcal: 0},
      ]),
    ).toEqual({
      food_day: '2026-12-01',
      known: 0.3,
      entries: 3,
      missing: 1,
      has_value: true,
      counts: true,
    });
  });

  it('counts kcal only if each entry has a value', () => {
    expect(value('kcal', [...many(19, {kcal: 100}), {}])?.counts).toBe(false);
    expect(value('kcal', [{kcal: 0}])?.counts).toBe(true);
  });

  it('counts exactly 90% of the kcal, but not less', () => {
    const at = (covered: number, rest: number) =>
      value('protein_g', [{kcal: covered, protein_g: 1}, {kcal: rest}])?.counts;
    expect(at(90, 10)).toBe(true);
    expect(at(89.999, 10.001)).toBe(false);
    // As floats, 0.9 / (0.7 + 0.2 + 0.1) is not exactly 90%.
    expect(
      value('protein_g', [
        {kcal: 0.7, protein_g: 1},
        {kcal: 0.2, protein_g: 1},
        {kcal: 0.1},
      ])?.counts,
    ).toBe(true);
  });

  it('counts a day with all values, also with unknown kcal', () => {
    expect(value('protein_g', [{protein_g: 1}])?.counts).toBe(true);
    expect(
      value('protein_g', [...many(19, {kcal: 100, protein_g: 1}), {}])?.counts,
    ).toBe(false);
  });

  it('uses the share of entries if all entries have 0 kcal', () => {
    const known = {kcal: 0, fibre_g: 0};
    expect(value('fibre_g', [...many(9, known), {kcal: 0}])?.counts).toBe(true);
    expect(value('fibre_g', [...many(8, known), {kcal: 0}])?.counts).toBe(
      false,
    );
  });

  it('does not count a nutrient that no entry knows', () => {
    expect(value('fibre_g', [{kcal: 0}])?.counts).toBe(false);
    expect(value('iron_mg', [{kcal: 100}])).toMatchObject({
      known: 0,
      missing: 1,
      counts: false,
    });
  });

  it('also uses 90% of the entries for sodium', () => {
    const salt = {kcal: 0};
    const food = {kcal: 100, sodium_mg: 10};
    expect(value('sodium_mg', [...many(9, food), salt])?.counts).toBe(true);
    expect(value('sodium_mg', [...many(8, food), salt])?.counts).toBe(false);
    // 9 of 10 entries, but only 50% of the kcal.
    expect(value('sodium_mg', [...many(9, food), {kcal: 900}])?.counts).toBe(
      false,
    );
  });

  it('reads a micro, and takes an absent key as missing', () => {
    expect(
      value('iron_mg', [{kcal: 95, micros: {iron_mg: 2}}, {kcal: 5}]),
    ).toMatchObject({known: 2, missing: 1, counts: true});
  });

  it('takes a partial value as missing, with a known minimum', () => {
    const partial = (values: NutrientsInput, names: string[]): LogEntry =>
      ({nutrients: withPartial(nutrients(values), names)}) as LogEntry;
    const read = (nutrient: MetricName, entries: LogEntry[]) =>
      nutrientDays(
        {food_days: [{...day([]), entries}], water_days: []},
        nutrient,
      );
    const small = {kcal: 10, protein_g: 1, micros: {potassium_mg: 5}};
    const full = partial({...small, kcal: 90}, []);
    const names = ['protein_g', 'potassium_mg'];
    expect(read('protein_g', [full, partial(small, names)])[0]).toMatchObject({
      known: 2,
      missing: 1,
      counts: true,
    });
    const large = partial({...small, kcal: 100}, names);
    for (const name of ['protein_g', 'potassium_mg'] as const) {
      expect(read(name, [full, large])[0]?.counts).toBe(false);
    }
    // A partial kcal value makes the 90% rule impossible.
    const noKcal = partial({...small, protein_g: null}, ['kcal']);
    expect(read('protein_g', [full, noKcal])[0]?.counts).toBe(false);
    // 0 can also be a minimum.
    const zero = read('kcal', [partial({kcal: 0}, ['kcal'])]);
    expect(describeValues(zero)).toMatchObject({mean: null, at_least: 0});
  });

  it('gives real zeros for a fast day', () => {
    const fast: DayData = {...day([]), status: 'fast'};
    expect(
      nutrientDays({food_days: [fast], water_days: []}, 'sodium_mg'),
    ).toEqual([
      {
        food_day: '2026-12-01',
        known: 0,
        entries: 0,
        missing: 0,
        has_value: true,
        counts: true,
      },
    ]);
  });

  it('uses only the water days for water', () => {
    expect(
      nutrientDays(
        {food_days: [day([{kcal: 1}])], water_days: [day([], 750)]},
        'water_ml',
      ),
    ).toEqual([
      {
        food_day: '2026-12-01',
        known: 750,
        entries: 0,
        missing: 0,
        has_value: true,
        counts: true,
      },
    ]);
  });
});
