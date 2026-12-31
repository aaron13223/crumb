import {describe, expect, it} from 'vitest';
import {comparePeriods, describeValues} from './statistics.ts';
import type {DayValue, Statistics} from './types.ts';

function day(known: number, more: Partial<DayValue> = {}): DayValue {
  return {
    food_day: '2026-03-01',
    known,
    entries: 2,
    missing: 0,
    has_value: true,
    counts: true,
    ...more,
  };
}

const unknownDay = day(0, {
  missing: 2,
  has_value: false,
  counts: false,
});
const fastDay = day(0, {entries: 0});

function statistics(mean: number | null, used: number): Statistics {
  return {days_used: used, mean, median: mean, sd: null, at_least: mean};
}

describe('describeValues', () => {
  it('gives null for each figure of an empty list', () => {
    expect(describeValues([])).toEqual({
      days_used: 0,
      mean: null,
      median: null,
      sd: null,
      at_least: null,
    });
  });

  it('gives no standard deviation for one day', () => {
    expect(describeValues([day(12)])).toEqual({
      days_used: 1,
      mean: 12,
      median: 12,
      sd: null,
      at_least: 12,
    });
  });

  it('gives the sample standard deviation from 2 days', () => {
    // Squares: 1 + 1 = 2. Divided by 1, the root is 1.414.
    expect(describeValues([day(10), day(12)]).sd).toBe(1.414);
  });

  it('sorts by number and uses the two middle values', () => {
    const result = describeValues([day(100), day(9), day(20), day(10)]);
    // 9, 10, 20, 100
    expect(result.median).toBe(15);
    expect(result.mean).toBe(34.75);
    expect(describeValues([day(100), day(9), day(20)]).median).toBe(20);
  });

  it('uses all days for at_least, but not for the mean', () => {
    const partly = day(5, {missing: 1, counts: false});
    const result = describeValues([day(10), partly, unknownDay]);
    expect(result).toEqual({
      days_used: 1,
      mean: 10,
      median: 10,
      sd: null,
      at_least: 5,
    });
  });

  it('gives at_least without a mean', () => {
    const partly = day(9, {missing: 1, counts: false});
    const result = describeValues([partly, unknownDay]);
    expect(result.mean).toBeNull();
    expect(result.at_least).toBe(4.5);
  });

  it('gives at_least null if nothing is known', () => {
    expect(describeValues([unknownDay, unknownDay]).at_least).toBeNull();
  });

  it('gives 0 for a period of only fast days', () => {
    expect(describeValues([fastDay, fastDay])).toEqual({
      days_used: 2,
      mean: 0,
      median: 0,
      sd: 0,
      at_least: 0,
    });
  });

  it('gives 0 for a known zero, also with unknown values', () => {
    expect(describeValues([day(0)]).at_least).toBe(0);
    const partly = day(0, {missing: 1, counts: false});
    expect(describeValues([partly]).at_least).toBe(0);
    expect(describeValues([unknownDay, fastDay]).at_least).toBe(0);
  });

  it('rounds each figure one time, to 3 decimals', () => {
    const result = describeValues([day(1), day(1), day(2)]);
    expect(result.mean).toBe(1.333);
    expect(result.at_least).toBe(1.333);
    expect(describeValues([day(0.001), day(0.002)]).median).toBe(0.002);
  });
});

describe('comparePeriods', () => {
  it('gives the figures of the period before and the change', () => {
    expect(comparePeriods(statistics(10.3, 14), statistics(10.1, 20))).toEqual({
      days_used: 20,
      mean: 10.1,
      change: 0.2,
      too_few_days: false,
    });
  });

  it('gives a negative change', () => {
    const result = comparePeriods(statistics(8, 14), statistics(10.5, 14));
    expect(result.change).toBe(-2.5);
  });

  it('gives no change if one mean is null', () => {
    const none = statistics(null, 0);
    const some = statistics(5, 14);
    expect(comparePeriods(none, some).change).toBeNull();
    expect(comparePeriods(some, none).change).toBeNull();
    expect(comparePeriods(some, none).mean).toBeNull();
  });

  it('finds too few days below 14 in one of the two periods', () => {
    const short = statistics(5, 13);
    const full = statistics(5, 14);
    expect(comparePeriods(full, full).too_few_days).toBe(false);
    expect(comparePeriods(short, full).too_few_days).toBe(true);
    expect(comparePeriods(full, short).too_few_days).toBe(true);
  });
});
