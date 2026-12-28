import {describe, expect, it} from 'vitest';
import {GOAL_METRICS} from '../../schemas/log.ts';
import type {Goal} from '../../schemas/log.ts';
import {memoryMain} from '../../../tests/fixtures/core.ts';
import {SqliteGoalService} from './goal_service.ts';

function goal(
  metric: Goal['metric'],
  kind: Goal['kind'],
  amount: number | null,
  startDate: string,
): Goal {
  return {metric, kind, amount, start_date: startDate};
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
});
