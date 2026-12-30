import {describe, expect, it} from 'vitest';
import {GOAL_METRICS} from '../../schemas/log.ts';
import type {Goal} from '../../schemas/log.ts';
import {memoryMain} from '../../../tests/fixtures/core.ts';
import {crumbError} from '../flow/test_helpers.ts';
import {SqliteGoalService} from './goal_service.ts';

function goal(
  metric: Goal['metric'],
  kind: Goal['kind'],
  amount: number | null,
  startDate: string,
): Goal {
  return {metric, kind, amount, start_date: startDate};
}

function range(
  amount: number | null,
  amountMax: number,
  startDate: string,
): Goal {
  return {
    ...goal('protein_g', 'range', amount, startDate),
    amount_max: amountMax,
  };
}

function makeService() {
  return new SqliteGoalService(memoryMain());
}

describe('SqliteGoalService', () => {
  it('returns no goals for a day with none active', () => {
    const service = makeService();
    expect(service.forDay('2026-12-27')).toEqual([]);
    expect(service.list()).toEqual([]);
  });

  it('returns active goals in GOAL_METRICS order', () => {
    const service = makeService();
    service.set([
      goal('water_ml', 'minimum', 2500, '2026-12-01'),
      goal('fat_g', 'maximum', 70, '2026-12-01'),
      goal('kcal', 'target', 2000, '2026-12-01'),
      goal('protein_g', 'minimum', 120, '2026-12-01'),
    ]);
    expect(service.forDay('2026-12-27').map(item => item.metric)).toEqual([
      'kcal',
      'protein_g',
      'fat_g',
      'water_ml',
    ]);
  });

  it('does not change last week when a new goal starts today', () => {
    const service = makeService();
    service.set([
      goal('kcal', 'target', 2000, '2026-12-01'),
      goal('water_ml', 'minimum', 2000, '2026-12-01'),
    ]);
    service.set([
      goal('kcal', 'target', 1800, '2026-12-27'),
      goal('water_ml', 'minimum', 2500, '2026-12-27'),
    ]);
    expect(service.forDay('2026-12-20')).toEqual([
      goal('kcal', 'target', 2000, '2026-12-01'),
      goal('water_ml', 'minimum', 2000, '2026-12-01'),
    ]);
    expect(service.forDay('2026-12-27')).toEqual([
      goal('kcal', 'target', 1800, '2026-12-27'),
      goal('water_ml', 'minimum', 2500, '2026-12-27'),
    ]);
  });

  it('replaces the same metric and start date', () => {
    const service = makeService();
    service.set([goal('protein_g', 'minimum', 100, '2026-12-01')]);
    service.set([goal('protein_g', 'target', 130, '2026-12-01')]);
    expect(service.list()).toEqual([
      goal('protein_g', 'target', 130, '2026-12-01'),
    ]);
    expect(service.forDay('2026-12-01')).toEqual([
      goal('protein_g', 'target', 130, '2026-12-01'),
    ]);
  });

  it('leaves out a metric whose newest goal ended with null', () => {
    const service = makeService();
    service.set([
      goal('kcal', 'target', 2000, '2026-12-01'),
      goal('kcal', 'target', null, '2026-12-20'),
    ]);
    expect(service.forDay('2026-12-10')).toEqual([
      goal('kcal', 'target', 2000, '2026-12-01'),
    ]);
    expect(service.forDay('2026-12-20')).toEqual([]);
    expect(service.forDay('2026-12-27')).toEqual([]);
    expect(service.list()).toEqual([
      goal('kcal', 'target', 2000, '2026-12-01'),
      goal('kcal', 'target', null, '2026-12-20'),
    ]);
  });

  it('can start a new goal after an ended one', () => {
    const service = makeService();
    service.set([
      goal('kcal', 'target', 2000, '2026-12-01'),
      goal('kcal', 'target', null, '2026-12-20'),
      goal('kcal', 'target', 1700, '2026-12-25'),
    ]);
    expect(service.forDay('2026-12-20')).toEqual([]);
    expect(service.forDay('2026-12-25')).toEqual([
      goal('kcal', 'target', 1700, '2026-12-25'),
    ]);
  });

  it('ignores goals that start after the day', () => {
    const service = makeService();
    service.set([goal('carbs_g', 'target', 250, '2026-12-28')]);
    expect(service.forDay('2026-12-27')).toEqual([]);
    expect(service.forDay('2026-12-28')).toEqual([
      goal('carbs_g', 'target', 250, '2026-12-28'),
    ]);
  });

  it('keeps kinds and lists every stored goal by metric and start date', () => {
    const service = makeService();
    service.set([
      goal('water_ml', 'minimum', 2000, '2026-12-10'),
      goal('water_ml', 'minimum', 2500, '2026-12-01'),
      goal('sodium_mg', 'maximum', 2300, '2026-12-01'),
      goal('kcal', 'target', 2000, '2026-12-01'),
    ]);
    expect(service.list()).toEqual([
      goal('kcal', 'target', 2000, '2026-12-01'),
      goal('sodium_mg', 'maximum', 2300, '2026-12-01'),
      goal('water_ml', 'minimum', 2500, '2026-12-01'),
      goal('water_ml', 'minimum', 2000, '2026-12-10'),
    ]);
    expect([...new Set(service.list().map(item => item.metric))]).toEqual(
      GOAL_METRICS.filter(metric =>
        ['kcal', 'sodium_mg', 'water_ml'].includes(metric),
      ),
    );
  });

  it('stores a range and gives amount_max only for a range', () => {
    const service = makeService();
    service.set([
      range(90, 130, '2026-12-01'),
      goal('kcal', 'target', 2000, '2026-12-01'),
    ]);
    const expected = [
      {metric: 'kcal', kind: 'target', amount: 2000, start_date: '2026-12-01'},
      {
        metric: 'protein_g',
        kind: 'range',
        amount: 90,
        amount_max: 130,
        start_date: '2026-12-01',
      },
    ];
    expect(service.list()).toStrictEqual(expected);
    expect(service.forDay('2026-12-27')).toStrictEqual(expected);
  });

  it('accepts a range with a minimum of 0 and a very small width', () => {
    const service = makeService();
    service.set([range(0, 0.001, '2026-12-01')]);
    expect(service.list()).toEqual([range(0, 0.001, '2026-12-01')]);
  });

  it('clears amount_max when a target replaces a range, and the reverse', () => {
    const service = makeService();
    service.set([range(90, 130, '2026-12-01')]);
    service.set([goal('protein_g', 'target', 110, '2026-12-01')]);
    expect(service.list()).toStrictEqual([
      goal('protein_g', 'target', 110, '2026-12-01'),
    ]);
    service.set([range(100, 140, '2026-12-01')]);
    expect(service.list()).toStrictEqual([range(100, 140, '2026-12-01')]);
  });

  it.each(['range', 'target', 'minimum', 'maximum'] as const)(
    'ends a range with amount null and the kind %s',
    kind => {
      const service = makeService();
      service.set([range(90, 130, '2026-12-01')]);
      service.set([goal('protein_g', kind, null, '2026-12-20')]);
      expect(service.forDay('2026-12-19')).toEqual([
        range(90, 130, '2026-12-01'),
      ]);
      expect(service.forDay('2026-12-20')).toEqual([]);
      expect(service.list()).toStrictEqual([
        range(90, 130, '2026-12-01'),
        goal('protein_g', kind, null, '2026-12-20'),
      ]);
      // On the same start date the end replaces the range.
      service.set([goal('protein_g', kind, null, '2026-12-01')]);
      expect(service.list()[0]).toStrictEqual(
        goal('protein_g', kind, null, '2026-12-01'),
      );
    },
  );

  it.each([
    [
      'a range without amount_max',
      goal('protein_g', 'range', 90, '2026-12-05'),
      'Send amount_max as the maximum.',
    ],
    [
      'amount_max equal to amount',
      range(90, 90, '2026-12-05'),
      'larger than amount',
    ],
    [
      'amount_max below amount',
      range(90, 80, '2026-12-05'),
      'larger than amount',
    ],
    [
      'amount_max with a target',
      {...goal('protein_g', 'target', 90, '2026-12-05'), amount_max: 130},
      'Remove amount_max, or send the kind range.',
    ],
    [
      'amount_max with a minimum',
      {...goal('protein_g', 'minimum', 90, '2026-12-05'), amount_max: 130},
      'Remove amount_max, or send the kind range.',
    ],
    [
      'amount_max with a maximum',
      {...goal('protein_g', 'maximum', 90, '2026-12-05'), amount_max: 130},
      'Remove amount_max, or send the kind range.',
    ],
    [
      'amount_max with amount null',
      range(null, 130, '2026-12-05'),
      'remove amount_max',
    ],
  ])('refuses %s and stores nothing', (_name, bad, message) => {
    const service = makeService();
    const good = goal('kcal', 'target', 2000, '2026-12-01');
    const error = crumbError(() => service.set([good, bad]));
    expect(error?.code).toBe('invalid_input');
    expect(error?.message).toContain('protein_g goal from 2026-12-05');
    expect(error?.message).toContain(message);
    expect(service.list()).toEqual([]);
  });

  it('refuses a bad goal that a later goal replaces in the same call', () => {
    const service = makeService();
    const error = crumbError(() =>
      service.set([range(90, 80, '2026-12-01'), range(90, 130, '2026-12-01')]),
    );
    expect(error?.code).toBe('invalid_input');
    expect(service.list()).toEqual([]);
  });

  it('keeps the last goal of a pair that is twice in one call', () => {
    const service = makeService();
    service.set([
      range(90, 130, '2026-12-01'),
      goal('protein_g', 'minimum', 100, '2026-12-01'),
    ]);
    expect(service.list()).toStrictEqual([
      goal('protein_g', 'minimum', 100, '2026-12-01'),
    ]);
  });
});
