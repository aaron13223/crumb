/**
 * @fileoverview Acceptance tests of the metrics, from the rules of the plan.
 * All data is invented. The clock stands on Sunday 2026-12-27.
 */
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import type {z} from 'zod';
import {addDays} from '../../src/core/day/calendar.ts';
import {NUTRIENT_KEYS} from '../../src/schemas/common.ts';
import type {NutrientKey} from '../../src/schemas/common.ts';
import {
  getLogOutputSchema,
  logFoodOutputSchema,
  logWaterOutputSchema,
  setDayOutputSchema,
  setGoalOutputSchema,
} from '../../src/schemas/log.ts';
import type {DayStatus, Goal} from '../../src/schemas/log.ts';
import {getMetricsOutputSchema} from '../../src/schemas/metrics.ts';
import type {
  GetMetricsOutput,
  NutrientMetrics,
} from '../../src/schemas/metrics.ts';
import {
  daysUntil,
  dish,
  startMetrics,
  TODAY,
  YESTERDAY,
} from '../fixtures/metrics.ts';
import type {Dish, MetricsCrumb} from '../fixtures/metrics.ts';
import {TRANSPORTS} from './clients.ts';
import type {ContractClient} from './clients.ts';

/** Calls that must work, over one transport. */
function actions(client: () => ContractClient) {
  async function ok<T extends z.ZodType>(
    schema: T,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<z.infer<T>> {
    const answer = await client().call(tool, args);
    expect(answer.error, tool).toBe('');
    return schema.parse(answer.data);
  }

  return {
    ok,
    async eat(day: string, ...dishes: Dish[]) {
      const answer = await ok(logFoodOutputSchema, 'log_food', {
        items: dishes.map(item => ({...item, food_day: day})),
      });
      expect(answer.logged).toBe(true);
      return answer.entries;
    },
    async drink(day: string, ml: number) {
      await ok(logWaterOutputSchema, 'log_water', {
        amount: ml,
        unit: 'ml',
        food_day: day,
      });
    },
    async mark(day: string, status: DayStatus) {
      await ok(setDayOutputSchema, 'set_day', {food_day: day, status});
    },
    async goal(...goals: Goal[]) {
      await ok(setGoalOutputSchema, 'set_goal', {goals});
    },
    metrics(args: Record<string, unknown> = {}): Promise<GetMetricsOutput> {
      return ok(getMetricsOutputSchema, 'get_metrics', args);
    },
    /** A call that Crumb must refuse with a message for the client. */
    async refused(args: Record<string, unknown>): Promise<string> {
      const answer = await client().call('get_metrics', args);
      expect(answer.ok).toBe(false);
      expect(answer.error).toContain('invalid_input');
      return answer.error;
    },
  };
}

function of(result: GetMetricsOutput, nutrient: string): NutrientMetrics {
  const found = result.nutrients.find(item => item.nutrient === nutrient);
  if (found === undefined) throw new Error(`No figures for ${nutrient}.`);
  return found;
}

/** The days that do not count, by reason. */
function leftOut(result: GetMetricsOutput): Record<string, string[]> {
  return Object.fromEntries(
    result.days.left_out
      .filter(part => part.food_days.length > 0)
      .map(part => [part.reason, [...part.food_days].sort()]),
  );
}

function goalOf(
  metric: Goal['metric'],
  kind: Goal['kind'],
  amount: number | null,
  start = '2026-12-01',
): Goal {
  return {metric, kind, amount, start_date: start};
}

function span(from: string, to: string, ...nutrients: string[]) {
  return {from, to, ...(nutrients.length === 0 ? {} : {nutrients})};
}

function times(count: number, item: Dish): Dish[] {
  return Array.from({length: count}, () => item);
}

describe.each(TRANSPORTS)('Metrics over %s', transport => {
  let crumb: MetricsCrumb;
  const act = actions(() => crumb[transport]);

  beforeEach(async () => {
    crumb = await startMetrics();
  });
  afterEach(() => crumb.close());

  describe('days that count', () => {
    it('uses the last 7 finished days by default', async () => {
      await act.eat('2026-12-19', dish({kcal: 9999}));
      await act.eat('2026-12-22', dish({kcal: 1800}));
      await act.eat('2026-12-24', dish({kcal: 2000}));
      await act.eat(YESTERDAY, dish({kcal: 2500}));
      await act.eat(TODAY, dish({kcal: 9999}));

      const result = await act.metrics();

      expect(result).toMatchObject({from: '2026-12-20', to: YESTERDAY});
      expect(result.days).toMatchObject({in_period: 7, counted: 3});
      expect(leftOut(result)).toEqual({
        no_food: ['2026-12-20', '2026-12-21', '2026-12-23', '2026-12-25'],
      });
      // Mean: 6300 / 3. Deviations -300, -100 and 400, so sd is
      // sqrt((90000 + 10000 + 160000) / 2) = sqrt(130000).
      expect(of(result, 'kcal')).toMatchObject({
        days_used: 3,
        mean: 2100,
        median: 2000,
        sd: 360.555,
        at_least: 2100,
        goals: [],
      });
      expect(result.nutrients.map(item => item.nutrient).sort()).toEqual(
        [...NUTRIENT_KEYS, 'water_ml'].sort(),
      );
      expect(result.previous).toBeNull();
      expect(result.groups).toEqual([]);
      expect(result.foods).toBeNull();
    });

    it('gives no standard deviation for one day', async () => {
      await act.eat(YESTERDAY, dish({kcal: 1500}));
      const result = await act.metrics();
      expect(of(result, 'kcal')).toMatchObject({
        days_used: 1,
        mean: 1500,
        median: 1500,
        sd: null,
      });
    });

    it('gives null, not 0, for a period without data', async () => {
      const result = await act.metrics();
      expect(result.days.counted).toBe(0);
      expect(of(result, 'kcal')).toMatchObject({
        days_used: 0,
        mean: null,
        median: null,
        sd: null,
        at_least: null,
      });
      expect(of(result, 'water_ml')).toMatchObject({
        days_used: 0,
        mean: null,
        at_least: null,
      });
    });

    it('leaves out today and future days', async () => {
      await act.eat(YESTERDAY, dish({kcal: 1000}));
      await act.eat(TODAY, dish({kcal: 500}));
      await act.mark(TODAY, 'incomplete');

      const result = await act.metrics(span('2026-12-25', '2026-12-29'));

      // "today" wins over "incomplete".
      expect(leftOut(result)).toEqual({
        no_food: ['2026-12-25'],
        today: [TODAY],
        future: ['2026-12-28', '2026-12-29'],
      });
      expect(result.days).toMatchObject({in_period: 5, counted: 1});
      expect(of(result, 'kcal').mean).toBe(1000);
    });

    it('leaves out incomplete days, for food and water', async () => {
      await act.eat('2026-12-24', dish({kcal: 2000}));
      await act.drink('2026-12-24', 1000);
      await act.eat('2026-12-25', dish({kcal: 500}));
      await act.drink('2026-12-25', 200);
      await act.mark('2026-12-25', 'incomplete');
      await act.mark(YESTERDAY, 'incomplete');

      const result = await act.metrics(span('2026-12-24', YESTERDAY));

      // "incomplete" wins over "no_food".
      expect(leftOut(result)).toEqual({
        incomplete: ['2026-12-25', YESTERDAY],
      });
      expect(result.days).toMatchObject({counted: 1, water_counted: 1});
      expect(of(result, 'kcal')).toMatchObject({days_used: 1, mean: 2000});
      expect(of(result, 'water_ml')).toMatchObject({
        days_used: 1,
        mean: 1000,
      });
    });

    it('counts a fast day with 0 for each nutrient', async () => {
      await act.goal(goalOf('protein_g', 'minimum', 50));
      await act.eat(
        YESTERDAY,
        dish({kcal: 2000, protein_g: 100, micros: {iron_mg: 10}}),
      );
      await act.mark('2026-12-25', 'fast');

      const result = await act.metrics(
        span('2026-12-25', YESTERDAY, 'kcal', 'protein_g', 'iron_mg', 'fat_g'),
      );

      expect(result.days.counted).toBe(2);
      expect(leftOut(result)).toEqual({});
      expect(result.days.check_days).toEqual([YESTERDAY]);
      expect(of(result, 'kcal')).toMatchObject({days_used: 2, mean: 1000});
      expect(of(result, 'iron_mg')).toMatchObject({days_used: 2, mean: 5});
      // Fat is not known yesterday. The fast day has a true 0.
      expect(of(result, 'fat_g')).toMatchObject({
        days_used: 1,
        mean: 0,
        at_least: 0,
      });
      expect(of(result, 'protein_g').goals).toMatchObject([
        {days: 2, met: 1, not_met: 1, not_certain: 0},
      ]);
    });

    it('ignores a fast if food is logged later', async () => {
      await act.mark('2026-12-25', 'fast');
      await act.eat('2026-12-25', dish({kcal: 600}));

      const result = await act.metrics(span('2026-12-25', '2026-12-25'));

      expect(of(result, 'kcal')).toMatchObject({days_used: 1, mean: 600});
      expect(result.days.check_days).toEqual(['2026-12-25']);
      const log = await act.ok(getLogOutputSchema, 'get_log', {
        from: '2026-12-25',
      });
      expect(log.days[0]?.status).toBeNull();
    });

    it.each([undefined, 'complete'] as const)(
      'makes no fast from a deleted last entry, status %s',
      async status => {
        await act.eat('2026-12-25', dish({kcal: 2000}));
        const [entry] = await act.eat(YESTERDAY, dish({kcal: 700}));
        if (status !== undefined) await act.mark(YESTERDAY, status);
        const deleted = await crumb[transport].call('delete_item', {
          id: entry?.id,
        });
        expect(deleted.error).toBe('');

        const result = await act.metrics(span('2026-12-25', YESTERDAY));

        expect(leftOut(result)).toEqual({no_food: [YESTERDAY]});
        expect(of(result, 'kcal')).toMatchObject({days_used: 1, mean: 2000});
      },
    );

    it('lists days with one meal and no status in check_days', async () => {
      const lunch = dish({kcal: 500});
      await act.eat('2026-12-21', lunch, dish({kcal: 500}, 'dinner'));
      await act.eat('2026-12-22', lunch, lunch);
      await act.eat('2026-12-23', lunch);
      await act.mark('2026-12-23', 'complete');
      await act.mark('2026-12-24', 'fast');
      await act.eat('2026-12-25', lunch);
      await act.mark('2026-12-25', 'incomplete');

      const result = await act.metrics(span('2026-12-21', '2026-12-25'));

      expect(result.days.check_days).toEqual(['2026-12-22']);
      expect(result.days.counted).toBe(4);
    });

    it('uses for water only the days with water', async () => {
      await act.goal(goalOf('water_ml', 'minimum', 2000));
      // A day with water and no food counts for water only.
      await act.drink('2026-12-22', 1500);
      await act.drink('2026-12-22', 500);
      await act.eat('2026-12-23', dish({kcal: 1000}));
      await act.mark('2026-12-24', 'fast');
      await act.drink('2026-12-24', 500);
      await act.eat('2026-12-25', dish({kcal: 1000}));
      await act.drink('2026-12-25', 9000);
      await act.mark('2026-12-25', 'incomplete');
      await act.drink(TODAY, 9000);

      const result = await act.metrics(span('2026-12-22', TODAY));

      expect(result.days).toMatchObject({counted: 2, water_counted: 2});
      expect(of(result, 'water_ml')).toMatchObject({
        days_used: 2,
        mean: 1250,
        at_least: 1250,
        goals: [{days: 2, met: 1, not_met: 1, not_certain: 0}],
      });
    });
  });

  describe('values that count', () => {
    it('counts kcal only if each entry has kcal', async () => {
      await act.eat(
        '2026-12-25',
        dish({kcal: 500, protein_g: 20}),
        dish({protein_g: 10}, 'dinner'),
      );
      await act.eat(YESTERDAY, dish({kcal: 1000, protein_g: 50}));

      const result = await act.metrics(span('2026-12-25', YESTERDAY));

      // at_least: (500 + 1000) / 2.
      expect(of(result, 'kcal')).toMatchObject({
        days_used: 1,
        mean: 1000,
        at_least: 750,
      });
      // Each entry has protein: (30 + 50) / 2.
      expect(of(result, 'protein_g')).toMatchObject({days_used: 2, mean: 40});
      expect(of(result, 'fat_g')).toMatchObject({
        days_used: 0,
        mean: null,
        median: null,
        sd: null,
        at_least: null,
      });
    });

    it('counts a nutrient from 90% of the kcal', async () => {
      // 900 of 1000 kcal: 90%.
      await act.eat(
        '2026-12-24',
        dish({kcal: 900, protein_g: 30}),
        dish({kcal: 100}),
      );
      // 899 of 1000 kcal: 89.9%.
      await act.eat(
        '2026-12-25',
        dish({kcal: 899, protein_g: 60}),
        dish({kcal: 101}),
      );
      // Not all kcal are known.
      await act.eat(YESTERDAY, dish({kcal: 950, protein_g: 90}), dish({}));

      const result = await act.metrics(
        span('2026-12-24', YESTERDAY, 'protein_g'),
      );

      // at_least: (30 + 60 + 90) / 3.
      expect(of(result, 'protein_g')).toMatchObject({
        days_used: 1,
        mean: 30,
        at_least: 60,
      });
    });

    it('treats a missing micronutrient as a missing value', async () => {
      await act.eat(
        '2026-12-25',
        dish({kcal: 950, micros: {iron_mg: 10}}),
        dish({kcal: 50}),
      );
      await act.eat(
        YESTERDAY,
        dish({kcal: 500, micros: {iron_mg: 4}}),
        dish({kcal: 500}),
      );

      const result = await act.metrics(
        span('2026-12-25', YESTERDAY, 'iron_mg'),
      );

      // at_least: (10 + 4) / 2.
      expect(of(result, 'iron_mg')).toMatchObject({
        days_used: 1,
        mean: 10,
        at_least: 7,
      });
    });

    it('uses the share of entries if all entries have 0 kcal', async () => {
      const sweet = dish({kcal: 0, sugar_g: 1});
      const blank = dish({kcal: 0});
      // 9 of 10 entries: 90%. 4 of 5 entries: 80%.
      await act.eat('2026-12-25', ...times(9, sweet), blank);
      await act.eat(YESTERDAY, ...times(4, sweet), blank);

      const result = await act.metrics(
        span('2026-12-25', YESTERDAY, 'kcal', 'sugar_g', 'protein_g'),
      );

      expect(of(result, 'kcal')).toMatchObject({days_used: 2, mean: 0});
      // at_least: (9 + 4) / 2.
      expect(of(result, 'sugar_g')).toMatchObject({
        days_used: 1,
        mean: 9,
        at_least: 6.5,
      });
      // No percent of 0 kcal.
      expect(of(result, 'protein_g').energy_percent).toBeNull();
    });

    it('requires 90% of the entries for sodium, because of salt', async () => {
      const salted = dish({kcal: 100, sodium_mg: 100});
      const salt = dish({kcal: 0}, 'lunch', 'Test Salt');
      // 9 of 10 entries and all kcal: counts, 900 mg.
      await act.eat('2026-12-23', ...times(9, salted), salt);
      // All kcal, but 1 of 2 entries: does not count, 800 mg. Sugar counts.
      await act.eat(
        '2026-12-24',
        dish({kcal: 500, sodium_mg: 800, sugar_g: 5}),
        salt,
      );
      // 8 of 10 entries: does not count, 800 mg.
      await act.eat('2026-12-25', ...times(8, salted), salt, salt);
      // 9 of 10 entries, but 90 of 1000 kcal: does not count, 900 mg.
      await act.eat(
        YESTERDAY,
        ...times(9, dish({kcal: 10, sodium_mg: 100})),
        dish({kcal: 910}),
      );

      const result = await act.metrics(
        span('2026-12-23', YESTERDAY, 'sodium_mg'),
      );
      // at_least: (900 + 800 + 800 + 900) / 4.
      expect(of(result, 'sodium_mg')).toMatchObject({
        days_used: 1,
        mean: 900,
        at_least: 850,
      });

      const sugar = await act.metrics(
        span('2026-12-24', '2026-12-24', 'sugar_g'),
      );
      expect(of(sugar, 'sugar_g')).toMatchObject({days_used: 1, mean: 5});
    });

    it('gives the percent of energy and the fibre per 1000 kcal', async () => {
      await act.eat(
        '2026-12-25',
        dish({
          kcal: 2000,
          protein_g: 100,
          carbs_g: 250,
          fat_g: 60,
          fibre_g: 30,
          micros: {saturated_fat_g: 20},
        }),
      );
      await act.eat(
        YESTERDAY,
        dish({kcal: 1000, protein_g: 25, fat_g: 40, fibre_g: 6}),
      );
      // Without kcal, this day is in no percent.
      await act.eat('2026-12-24', dish({protein_g: 999, fibre_g: 99}));

      const result = await act.metrics(
        span(
          '2026-12-24',
          YESTERDAY,
          'kcal',
          'protein_g',
          'carbs_g',
          'fat_g',
          'saturated_fat_g',
          'fibre_g',
        ),
      );

      // (100 + 25) * 4 / 3000. A mean of the daily percents gives 15.
      expect(of(result, 'protein_g').energy_percent).toBe(16.667);
      // Only one day has carbohydrates: 250 * 4 / 2000.
      expect(of(result, 'carbs_g').energy_percent).toBe(50);
      // (60 + 40) * 9 / 3000.
      expect(of(result, 'fat_g').energy_percent).toBe(30);
      // 20 * 9 / 2000.
      expect(of(result, 'saturated_fat_g').energy_percent).toBe(9);
      // (30 + 6) * 1000 / 3000.
      expect(of(result, 'fibre_g').per_1000_kcal).toBe(12);
      expect(of(result, 'kcal').energy_percent).toBeUndefined();
      expect(of(result, 'protein_g').per_1000_kcal).toBeUndefined();
    });
  });

  describe('goal results', () => {
    it('counts a target as within at exactly 15%', async () => {
      await act.goal(goalOf('kcal', 'target', 2000));
      // The limits are 1700 and 2300.
      await act.eat('2026-12-23', dish({kcal: 1700}));
      await act.eat('2026-12-24', dish({kcal: 2300}));
      await act.eat('2026-12-25', dish({kcal: 1699}));
      await act.eat(YESTERDAY, dish({kcal: 2301}));

      const result = await act.metrics(span('2026-12-23', YESTERDAY, 'kcal'));

      const [goal] = of(result, 'kcal').goals;
      expect(of(result, 'kcal').goals).toHaveLength(1);
      expect(goal).toMatchObject({
        kind: 'target',
        amount: 2000,
        amount_max: null,
        tolerance_percent: 15,
        start_date: '2026-12-01',
        days: 4,
        below: 1,
        within: 2,
        above: 1,
        not_certain: 0,
      });
      expect(goal?.met).toBeUndefined();
    });

    it('has no float error at the limits of a target', async () => {
      // In float numbers, 100 * 1.15 is a little less than 115.
      await act.goal(goalOf('protein_g', 'target', 100));
      await act.eat('2026-12-23', dish({kcal: 500, protein_g: 85}));
      await act.eat('2026-12-24', dish({kcal: 500, protein_g: 115}));
      await act.eat('2026-12-25', dish({kcal: 500, protein_g: 84.9}));
      await act.eat(YESTERDAY, dish({kcal: 500, protein_g: 115.1}));

      const result = await act.metrics(
        span('2026-12-23', YESTERDAY, 'protein_g'),
      );

      expect(of(result, 'protein_g').goals).toMatchObject([
        {days: 4, below: 1, within: 2, above: 1, not_certain: 0},
      ]);
    });

    it.each([
      // The values are 99, 100 and 101.
      ['minimum', {met: 2, not_met: 1}],
      ['maximum', {met: 2, not_met: 1}],
    ] as const)('includes the limit of a %s', async (kind, expected) => {
      await act.goal(goalOf('protein_g', kind, 100));
      await act.eat('2026-12-24', dish({protein_g: 99, kcal: 500}));
      await act.eat('2026-12-25', dish({protein_g: 100, kcal: 500}));
      await act.eat(YESTERDAY, dish({protein_g: 101, kcal: 500}));

      const result = await act.metrics(
        span('2026-12-24', YESTERDAY, 'protein_g'),
      );

      const [goal] = of(result, 'protein_g').goals;
      expect(goal).toMatchObject({
        ...expected,
        kind,
        tolerance_percent: null,
        days: 3,
        not_certain: 0,
      });
      expect(goal?.within).toBeUndefined();
    });

    it('judges a range goal with both limits', async () => {
      await act.goal({
        ...goalOf('fibre_g', 'range', 25),
        amount_max: 40,
      });
      await act.eat('2026-12-23', dish({kcal: 500, fibre_g: 25}));
      await act.eat('2026-12-24', dish({kcal: 500, fibre_g: 40}));
      await act.eat('2026-12-25', dish({kcal: 500, fibre_g: 24.9}));
      await act.eat(YESTERDAY, dish({kcal: 500, fibre_g: 40.1}));

      const result = await act.metrics(
        span('2026-12-23', YESTERDAY, 'fibre_g'),
      );

      expect(of(result, 'fibre_g').goals).toMatchObject([
        {
          kind: 'range',
          amount: 25,
          amount_max: 40,
          tolerance_percent: null,
          days: 4,
          below: 1,
          within: 2,
          above: 1,
          not_certain: 0,
        },
      ]);
    });

    /**
     * Known sodium: 2500 and more, 500 and more, exactly 1500, and nothing.
     * Only the day with 1500 counts for the mean.
     */
    async function partlyKnownSodium(): Promise<void> {
      const rest = dish({kcal: 100});
      await act.eat('2026-12-23', dish({kcal: 100, sodium_mg: 2500}), rest);
      await act.eat('2026-12-24', dish({kcal: 100, sodium_mg: 500}), rest);
      await act.eat('2026-12-25', dish({kcal: 100, sodium_mg: 1500}));
      await act.eat(YESTERDAY, rest);
    }

    it.each([
      ['maximum', 2000, {met: 1, not_met: 1, not_certain: 2}],
      ['minimum', 500, {met: 3, not_met: 0, not_certain: 1}],
      // The limits are 850 and 1150.
      ['target', 1000, {below: 0, within: 0, above: 2, not_certain: 2}],
    ] as const)(
      'is certain where the known sodium is sufficient: %s',
      async (kind, amount, expected) => {
        await act.goal(goalOf('sodium_mg', kind, amount));
        await partlyKnownSodium();

        const result = await act.metrics(
          span('2026-12-23', YESTERDAY, 'sodium_mg'),
        );

        // at_least: (2500 + 500 + 1500 + 0) / 4.
        expect(of(result, 'sodium_mg')).toMatchObject({
          days_used: 1,
          mean: 1500,
          at_least: 1125,
          goals: [{...expected, days: 4}],
        });
      },
    );

    it('is certain above a range and not below it', async () => {
      await act.goal({
        ...goalOf('sodium_mg', 'range', 1000),
        amount_max: 2000,
      });
      await partlyKnownSodium();

      const result = await act.metrics(
        span('2026-12-23', YESTERDAY, 'sodium_mg'),
      );

      expect(of(result, 'sodium_mg').goals).toMatchObject([
        {days: 4, below: 0, within: 1, above: 1, not_certain: 2},
      ]);
    });

    it('judges each day against the goal of that day', async () => {
      await act.goal(goalOf('kcal', 'maximum', 2500));
      await act.goal(goalOf('kcal', 'maximum', 2000, '2026-12-25'));
      await act.eat('2026-12-23', dish({kcal: 2200}));
      await act.eat('2026-12-24', dish({kcal: 2600}));
      await act.eat('2026-12-25', dish({kcal: 2200}));
      await act.eat(YESTERDAY, dish({kcal: 1900}));

      const result = await act.metrics(span('2026-12-23', YESTERDAY, 'kcal'));

      expect(of(result, 'kcal').goals).toMatchObject([
        {
          amount: 2500,
          start_date: '2026-12-01',
          days: 2,
          met: 1,
          not_met: 1,
        },
        {
          amount: 2000,
          start_date: '2026-12-25',
          days: 2,
          met: 1,
          not_met: 1,
        },
      ]);
    });

    it('stops at the day where a goal ends', async () => {
      await act.goal(goalOf('protein_g', 'minimum', 50, '2026-12-24'));
      await act.goal(goalOf('protein_g', 'minimum', null, '2026-12-25'));
      // Before the start, during the goal and after the end.
      await act.eat('2026-12-23', dish({kcal: 500, protein_g: 60}));
      await act.eat('2026-12-24', dish({kcal: 500, protein_g: 60}));
      await act.eat('2026-12-25', dish({kcal: 500, protein_g: 10}));

      const result = await act.metrics(
        span('2026-12-23', '2026-12-25', 'protein_g'),
      );

      expect(of(result, 'protein_g').goals).toMatchObject([
        {amount: 50, days: 1, met: 1, not_met: 0},
      ]);
    });

    it('adds each metric with a goal to the default list', async () => {
      await act.goal(goalOf('potassium_mg', 'minimum', 3000));
      await act.eat(YESTERDAY, dish({kcal: 500, micros: {potassium_mg: 3000}}));

      const result = await act.metrics();

      expect(result.nutrients.map(item => item.nutrient).sort()).toEqual(
        [...NUTRIENT_KEYS, 'potassium_mg', 'water_ml'].sort(),
      );
      expect(of(result, 'potassium_mg').goals).toMatchObject([
        {days: 1, met: 1},
      ]);
    });
  });

  describe('compare', () => {
    const nutrients = ['kcal'];
    const args = {
      from: '2026-12-13',
      to: YESTERDAY,
      nutrients,
      compare: 'previous',
    };

    /** 14 days of 2000 kcal, and 14 days of 1800 kcal before them. */
    function twoPeriods(): void {
      crumb.seed(daysUntil(YESTERDAY, 14), [dish({kcal: 2000})]);
      crumb.seed(daysUntil('2026-12-12', 14), [dish({kcal: 1800})]);
    }

    it('compares with the same number of days before from', async () => {
      twoPeriods();
      const result = await act.metrics(args);
      expect(result.previous).toEqual({from: '2026-11-29', to: '2026-12-12'});
      expect(of(result, 'kcal').previous).toEqual({
        days_used: 14,
        mean: 1800,
        change: 200,
        too_few_days: false,
      });
    });

    it.each(['2026-12-01', '2026-12-20'])(
      'sets too_few_days if %s does not count',
      async day => {
        twoPeriods();
        await act.mark(day, 'incomplete');
        const result = await act.metrics(args);
        expect(of(result, 'kcal').previous).toMatchObject({
          too_few_days: true,
          change: 200,
        });
      },
    );

    it('gives no change without data before', async () => {
      await act.eat(YESTERDAY, dish({kcal: 2000}));
      const result = await act.metrics(args);
      expect(of(result, 'kcal').previous).toEqual({
        days_used: 0,
        mean: null,
        change: null,
        too_few_days: true,
      });
    });

    it('refuses compare with group_by', async () => {
      await act.refused({compare: 'previous', group_by: 'week'});
    });
  });

  describe('groups', () => {
    beforeEach(async () => {
      // Monday, Tuesday, Monday, Tuesday.
      await act.eat('2026-11-30', dish({kcal: 1000, protein_g: 40}));
      await act.eat(
        '2026-12-01',
        dish({kcal: 300, protein_g: 10}, 'breakfast'),
        dish({kcal: 900, protein_g: 50}, 'dinner'),
      );
      await act.eat('2026-12-07', dish({kcal: 1400, protein_g: 80}));
      await act.eat('2026-12-08', dish({kcal: 2000}, 'dinner'));
    });

    /** Key, days, kcal mean, protein mean, days used for protein. */
    type Row = [string, number, number, number | null, number];

    const rows: Record<string, Row[]> = {
      day: [
        ['2026-11-30', 1, 1000, 40, 1],
        ['2026-12-01', 1, 1200, 60, 1],
        ['2026-12-07', 1, 1400, 80, 1],
        ['2026-12-08', 1, 2000, null, 0],
      ],
      week: [
        ['2026-11-30', 2, 1100, 50, 2],
        ['2026-12-07', 2, 1700, 80, 1],
      ],
      // December: 4600 / 3.
      month: [
        ['2026-11', 1, 1000, 40, 1],
        ['2026-12', 3, 1533.333, 70, 2],
      ],
      weekday: [
        ['monday', 2, 1200, 60, 2],
        ['tuesday', 2, 1600, 60, 1],
      ],
      meal: [
        ['breakfast', 1, 300, 10, 1],
        ['lunch', 2, 1200, 60, 2],
        ['dinner', 2, 1450, 50, 1],
      ],
    };

    it.each(Object.keys(rows))('groups by %s', async groupBy => {
      const result = await act.metrics({
        ...span('2026-11-30', '2026-12-08', 'kcal', 'protein_g'),
        group_by: groupBy,
      });
      expect(result.nutrients).toEqual([]);
      expect(result.foods).toBeNull();
      expect(result.groups).toEqual(
        (rows[groupBy] ?? []).map(([key, days, kcal, protein, used]) => ({
          key,
          days,
          values: {
            kcal: {mean: kcal, days_used: days},
            protein_g: {mean: protein, days_used: used},
          },
        })),
      );
    });
  });

  it('gives the water of each group', async () => {
    await act.eat('2026-12-25', dish({kcal: 500}));
    await act.drink('2026-12-25', 1000);
    await act.eat(YESTERDAY, dish({kcal: 500}));

    const result = await act.metrics({
      ...span('2026-12-25', YESTERDAY, 'water_ml'),
      group_by: 'day',
    });

    expect(result.groups.map(group => group.values['water_ml'])).toEqual([
      {mean: 1000, days_used: 1},
      {mean: null, days_used: 0},
    ]);
  });

  describe('top foods', () => {
    const args = {
      from: '2026-12-25',
      to: TODAY,
      nutrients: ['protein_g'],
      group_by: 'food',
    };

    beforeEach(async () => {
      // demo:1 has 6.8 g of protein in 100 g.
      const dal = (grams: number) => ({
        food_key: 'demo:1',
        grams,
        meal: 'lunch' as const,
      });
      for (const [day, grams, extra] of [
        ['2026-12-25', 100, dish({protein_g: 20}, 'lunch', 'Test Bar')],
        [YESTERDAY, 200, dish({kcal: 90}, 'lunch', 'Test Bar')],
      ] as const) {
        const answer = await act.ok(logFoodOutputSchema, 'log_food', {
          items: [
            {...dal(grams), food_day: day},
            {...extra, food_day: day},
          ],
        });
        expect(answer.logged).toBe(true);
      }
      await act.eat(
        YESTERDAY,
        dish({protein_g: 9.6}, 'lunch', 'Test Soup'),
        dish({kcal: 30}, 'lunch', 'Test Sauce'),
      );
      await act.eat(TODAY, dish({protein_g: 500}, 'lunch', 'Test Feast'));
    });

    it('ranks the foods of one nutrient', async () => {
      const result = await act.metrics(args);

      expect(result.nutrients).toEqual([]);
      expect(result.groups).toEqual([]);
      // Total: 6.8 + 13.6 + 20 + 9.6 = 50.
      expect(result.foods).toMatchObject({
        nutrient: 'protein_g',
        known_total: 50,
        entries_without_value: 2,
        food_count: 4,
      });
      expect(result.foods?.foods).toMatchObject([
        {
          food_key: 'demo:1',
          name: 'Dal',
          amount: 20.4,
          share: 40.8,
          entries: 2,
          entries_without_value: 0,
        },
        {
          food_key: null,
          name: 'Test Bar',
          amount: 20,
          share: 40,
          entries: 2,
          entries_without_value: 1,
        },
        {name: 'Test Soup', amount: 9.6, share: 19.2},
        {name: 'Test Sauce', amount: null, share: null},
      ]);
    });

    it('cuts only the list with limit', async () => {
      const result = await act.metrics({...args, limit: 2});
      expect(result.foods?.foods.map(food => food.name)).toEqual([
        'Dal',
        'Test Bar',
      ]);
      expect(result.foods).toMatchObject({known_total: 50, food_count: 4});
    });

    it.each([
      ['two nutrients', ['protein_g', 'kcal']],
      ['water', ['water_ml']],
      ['no nutrient', undefined],
    ])('refuses %s', async (_name, nutrients) => {
      await act.refused({
        from: '2026-12-25',
        group_by: 'food',
        ...(nutrients === undefined ? {} : {nutrients}),
      });
    });
  });

  describe('limits', () => {
    it('accepts 366 days and refuses 367 days', async () => {
      const result = await act.metrics(span('2025-12-26', YESTERDAY));
      expect(result.days.in_period).toBe(366);
      await act.refused(span('2025-12-25', YESTERDAY));
    });

    it('accepts 62 groups and refuses 63 groups', async () => {
      const days = daysUntil(YESTERDAY, 63);
      crumb.seed(days, [dish({kcal: 100})]);
      const args = {
        from: addDays(YESTERDAY, -62),
        to: YESTERDAY,
        nutrients: ['kcal'],
        group_by: 'day',
      };

      const error = await act.refused(args);
      expect(error).toMatch(/week|month/);

      const fits = await act.metrics({...args, from: addDays(args.from, 1)});
      expect(fits.groups).toHaveLength(62);
    });
  });
});

describe('REST, MCP and get_log', () => {
  let crumb: MetricsCrumb;
  const act = actions(() => crumb.REST);

  beforeEach(async () => {
    crumb = await startMetrics();
  });
  afterEach(() => crumb.close());

  /** Two weeks with each kind of day. */
  async function mixedDays(): Promise<void> {
    await act.eat(
      '2026-12-14',
      dish({
        kcal: 900,
        protein_g: 30,
        sodium_mg: 400,
        micros: {iron_mg: 8},
      }),
      dish({kcal: 100}, 'dinner'),
    );
    await act.drink('2026-12-14', 1500);
    await act.eat(
      '2026-12-15',
      dish({kcal: 500, protein_g: 20}),
      dish({protein_g: 5, micros: {iron_mg: 2}}),
    );
    await act.mark('2026-12-16', 'fast');
    await act.eat('2026-12-17', dish({kcal: 5000, protein_g: 500}));
    await act.drink('2026-12-17', 5000);
    await act.mark('2026-12-17', 'incomplete');
    await act.eat(
      '2026-12-18',
      dish({kcal: 1000, protein_g: 70, fibre_g: 9, micros: {zinc_mg: 3}}),
      dish({kcal: 1000}, 'dinner'),
    );
    await act.drink('2026-12-19', 700);
    await act.eat(
      '2026-12-20',
      dish({
        kcal: 1500,
        protein_g: 60,
        carbs_g: 200,
        fat_g: 50,
        fibre_g: 25,
        sugar_g: 40,
        sodium_mg: 1800,
        micros: {iron_mg: 12, zinc_mg: 9, vitamin_c_mg: 70},
      }),
    );
    await act.eat('2026-12-22', dish({kcal: 1000}));
    await act.eat(TODAY, dish({kcal: 9000, protein_g: 900}));
    await act.drink(TODAY, 9000);
  }

  const NAMES = [
    ...NUTRIENT_KEYS,
    'iron_mg',
    'zinc_mg',
    'vitamin_c_mg',
    'water_ml',
  ];

  function isKey(name: string): name is NutrientKey {
    return (NUTRIENT_KEYS as readonly string[]).includes(name);
  }

  it.each([
    ['week', '2026-12-14', '2026-12-20'],
    ['week', '2026-12-21', TODAY],
    ['month', '2026-12-14', TODAY],
  ])(
    'gives the same means in the %s view from %s to %s',
    async (view, from, to) => {
      await mixedDays();
      const log = await act.ok(getLogOutputSchema, 'get_log', {from, to, view});
      const metrics = await act.metrics(span(from, to, ...NAMES));
      expect(log.averages).toHaveLength(1);
      const [average] = log.averages;

      const fromLog = NAMES.map(name => {
        if (name === 'water_ml') {
          return [name, average?.water_ml, average?.days_with_water];
        }
        const mean = isKey(name)
          ? average?.average[name]
          : average?.average.micros[name];
        return [name, mean ?? null, average?.days_used[name] ?? 0];
      });
      const fromMetrics = NAMES.map(name => {
        const figures = of(metrics, name);
        return [name, figures.mean, figures.days_used];
      });
      expect(fromLog).toEqual(fromMetrics);
    },
  );

  it('gives these means for the first week', async () => {
    await mixedDays();
    const result = await act.metrics(
      span('2026-12-14', '2026-12-20', ...NAMES),
    );
    // Days 14, 16, 18 and 20: (1000 + 0 + 2000 + 1500) / 4.
    expect(of(result, 'kcal')).toMatchObject({days_used: 4, mean: 1125});
    // Days 14, 15, 16 and 20: (30 + 25 + 0 + 60) / 4.
    expect(of(result, 'protein_g')).toMatchObject({
      days_used: 4,
      mean: 28.75,
    });
    // Days 14, 16 and 20: (8 + 0 + 12) / 3.
    expect(of(result, 'iron_mg')).toMatchObject({days_used: 3, mean: 6.667});
    // Days 14 and 19: (1500 + 700) / 2.
    expect(of(result, 'water_ml')).toMatchObject({days_used: 2, mean: 1100});
  });

  it.each<[string, Record<string, unknown>]>([
    ['the default', {}],
    [
      'compare',
      {
        ...span('2026-12-14', '2026-12-20', 'kcal', 'iron_mg'),
        compare: 'previous',
      },
    ],
    ['weeks', {from: '2026-12-14', group_by: 'week'}],
    ['meals', {from: '2026-12-14', group_by: 'meal'}],
    [
      'foods',
      {from: '2026-12-14', nutrients: ['kcal'], group_by: 'food', limit: 1},
    ],
  ])('gives the same answer over REST and MCP: %s', async (_name, args) => {
    await mixedDays();
    await act.goal(goalOf('kcal', 'target', 1200));
    const rest = await crumb.REST.call('get_metrics', args);
    const mcp = await crumb.MCP.call('get_metrics', args);
    expect(rest.error).toBe('');
    expect(mcp.error).toBe('');
    expect(mcp.data).toEqual(rest.data);
  });

  it('gives all goals on a day without food', async () => {
    const goals = [
      goalOf('kcal', 'maximum', 2500),
      goalOf('kcal', 'maximum', 2000, '2026-12-30'),
      goalOf('protein_g', 'minimum', 50),
      goalOf('protein_g', 'minimum', null, '2026-12-20'),
    ];
    await act.goal(...goals);

    const answer = await crumb.getGoals();
    expect(answer.error).toBe('');
    const read = setGoalOutputSchema.parse(answer.data);
    expect(read.goals).toEqual([goals[0]]);
    expect(read.history).toEqual(goals);

    const empty = await crumb.MCP.call('set_goal', {});
    expect(empty.error).toBe('');
    expect(empty.data).toEqual(answer.data);
  });
});

describe('a year with 20 entries each day', () => {
  let crumb: MetricsCrumb;

  beforeEach(async () => {
    crumb = await startMetrics();
    // 366 days and 7320 entries.
    crumb.seed(
      daysUntil(YESTERDAY, 366),
      times(20, dish({kcal: 100, protein_g: 5})),
    );
  });
  afterEach(() => crumb.close());

  it.each(TRANSPORTS)(
    'by week is small and fast over %s',
    async transport => {
      const act = actions(() => crumb[transport]);
      const start = performance.now();
      const result = await act.metrics({
        ...span('2025-12-26', YESTERDAY),
        group_by: 'week',
      });
      // A wide limit, for a busy computer.
      expect(performance.now() - start).toBeLessThan(10_000);

      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(40 * 1024);
      expect(result.days.counted).toBe(366);
      expect(result.groups).toHaveLength(53);
      // 2025-12-26 is a Friday, and 2026-12-26 is a Saturday.
      expect(result.groups[0]).toMatchObject({key: '2025-12-22', days: 3});
      expect(result.groups.at(-1)).toMatchObject({key: '2026-12-21', days: 6});
      expect(result.groups[1]?.values).toMatchObject({
        kcal: {mean: 2000, days_used: 7},
        protein_g: {mean: 100, days_used: 7},
      });
    },
    60_000,
  );
});
