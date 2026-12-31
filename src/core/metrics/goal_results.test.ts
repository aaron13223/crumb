import {describe, expect, it} from 'vitest';
import type {Goal, GoalKind} from '../../schemas/log.ts';
import {goalResultSchema} from '../../schemas/metrics.ts';
import {judgeGoals} from './goal_results.ts';
import type {DayValue} from './types.ts';

function goal(
  kind: GoalKind,
  amount: number | null,
  startDate = '2026-03-01',
  amountMax?: number,
): Goal {
  return {
    metric: 'protein_g',
    kind,
    amount,
    ...(amountMax === undefined ? {} : {amount_max: amountMax}),
    start_date: startDate,
  };
}

function day(
  known: number,
  missing = 0,
  foodDay = '2026-03-02',
  counts = missing === 0,
): DayValue {
  return {
    food_day: foodDay,
    known,
    entries: 3,
    missing,
    has_value: missing < 3,
    counts,
  };
}

/** The one counter that is 1 for this day. */
function outcome(row: Goal, value: DayValue): string {
  const [result] = judgeGoals('protein_g', [value], [row]);
  const names = [
    'met',
    'not_met',
    'below',
    'within',
    'above',
    'not_certain',
  ] as const;
  return names.filter(name => result?.[name] === 1).join();
}

describe('judgeGoals', () => {
  it.each([
    [49.999, 0, 'not_met'],
    [50, 0, 'met'],
    [50.001, 0, 'met'],
    [49.999, 1, 'not_certain'],
    [50, 1, 'met'],
    [0, 3, 'not_certain'],
  ])('judges a minimum of 50: %f, %i missing', (known, missing, expected) => {
    expect(outcome(goal('minimum', 50), day(known, missing))).toBe(expected);
  });

  it.each([
    [49.999, 0, 'met'],
    [50, 0, 'met'],
    [50.001, 0, 'not_met'],
    [50, 1, 'not_certain'],
    [50.001, 1, 'not_met'],
    [0, 3, 'not_certain'],
  ])('judges a maximum of 50: %f, %i missing', (known, missing, expected) => {
    expect(outcome(goal('maximum', 50), day(known, missing))).toBe(expected);
  });

  it.each([
    [39.999, 0, 'below'],
    [40, 0, 'within'],
    [60, 0, 'within'],
    [60.001, 0, 'above'],
    [10, 1, 'not_certain'],
    [50, 1, 'not_certain'],
    [60, 1, 'not_certain'],
    [60.001, 1, 'above'],
    [0, 3, 'not_certain'],
  ])('judges a range of 40 to 60: %f, %i missing', (known, missing, want) => {
    const range = goal('range', 40, '2026-03-01', 60);
    expect(outcome(range, day(known, missing))).toBe(want);
  });

  it.each([
    [84.999, 0, 'below'],
    [85, 0, 'within'],
    [115, 0, 'within'],
    [115.001, 0, 'above'],
    [50, 1, 'not_certain'],
    [100, 1, 'not_certain'],
    [115, 1, 'not_certain'],
    [115.001, 1, 'above'],
    [0, 3, 'not_certain'],
  ])('judges a target of 100: %f, %i missing', (known, missing, expected) => {
    expect(outcome(goal('target', 100), day(known, missing))).toBe(expected);
  });

  // In floats, 180 * 1.15 is below 207 and 2.2 * 0.85 is above 1.87.
  it.each([
    [100, 115],
    [180, 207],
    [2.2, 1.87],
    [2.2, 2.53],
  ])('keeps a limit of target %f within: %f', (amount, known) => {
    expect(outcome(goal('target', amount), day(known))).toBe('within');
  });

  it('does not let a day that counts hide a missing value', () => {
    const value = day(40, 1, '2026-03-02', true);
    expect(outcome(goal('maximum', 50), value)).toBe('not_certain');
  });

  it('judges an amount of 0', () => {
    expect(outcome(goal('minimum', 0), day(0, 2))).toBe('met');
    expect(outcome(goal('maximum', 0), day(0))).toBe('met');
    expect(outcome(goal('maximum', 0), day(0, 1))).toBe('not_certain');
    expect(outcome(goal('maximum', 0), day(0.001))).toBe('not_met');
    expect(outcome(goal('target', 0), day(0))).toBe('within');
    expect(outcome(goal('target', 0), day(0.001))).toBe('above');
    expect(outcome(goal('range', 0, '2026-03-01', 5), day(0))).toBe('within');
  });

  it('gives only the counters of the kind, also when 0', () => {
    expect(judgeGoals('protein_g', [day(60)], [goal('minimum', 50)])).toEqual([
      {
        kind: 'minimum',
        amount: 50,
        amount_max: null,
        tolerance_percent: null,
        start_date: '2026-03-01',
        days: 1,
        met: 1,
        not_met: 0,
        not_certain: 0,
      },
    ]);
  });

  it('follows a goal that changes, ends and starts again', () => {
    // The rows are not in order. 2026-03-01 has no goal yet.
    const goals = [
      goal('target', 100, '2026-03-08'),
      goal('minimum', 50, '2026-03-02'),
      goal('maximum', null, '2026-03-06'),
      goal('range', 40, '2026-03-04', 60),
      {...goal('maximum', 1, '2026-03-03'), metric: 'fat_g' as const},
    ];
    const values = [
      day(100, 0, '2026-03-09'),
      day(55, 0, '2026-03-01'),
      day(55, 0, '2026-03-02'),
      day(45, 0, '2026-03-03'),
      day(45, 0, '2026-03-04'),
      day(70, 0, '2026-03-05'),
      day(70, 0, '2026-03-06'),
      day(70, 0, '2026-03-07'),
      day(10, 1, '2026-03-08'),
    ];
    const results = judgeGoals('protein_g', values, goals);
    expect(results).toEqual([
      {
        kind: 'minimum',
        amount: 50,
        amount_max: null,
        tolerance_percent: null,
        start_date: '2026-03-02',
        days: 2,
        met: 1,
        not_met: 1,
        not_certain: 0,
      },
      {
        kind: 'range',
        amount: 40,
        amount_max: 60,
        tolerance_percent: null,
        start_date: '2026-03-04',
        days: 2,
        below: 0,
        within: 1,
        above: 1,
        not_certain: 0,
      },
      {
        kind: 'target',
        amount: 100,
        amount_max: null,
        tolerance_percent: 15,
        start_date: '2026-03-08',
        days: 2,
        below: 0,
        within: 1,
        above: 0,
        not_certain: 1,
      },
    ]);
    for (const result of results) goalResultSchema.parse(result);
  });

  it('gives no result without a goal or a day', () => {
    expect(judgeGoals('protein_g', [day(1)], [])).toEqual([]);
    expect(judgeGoals('protein_g', [], [goal('minimum', 1)])).toEqual([]);
    expect(judgeGoals('fat_g', [day(1)], [goal('minimum', 1)])).toEqual([]);
    const ended = [goal('minimum', 1), goal('minimum', null, '2026-03-02')];
    expect(judgeGoals('protein_g', [day(1)], ended)).toEqual([]);
  });
});
