import {describe, expect, it, vi} from 'vitest';
import {
  FixedClock,
  memoryMain,
  nutrients,
} from '../../../tests/fixtures/core.ts';
import type {Meal, NutrientsInput} from '../../schemas/common.ts';
import {getMetricsInputSchema} from '../../schemas/metrics.ts';
import {addDays} from '../day/calendar.ts';
import {ClockDayRules} from '../day/day_rules.ts';
import {SqliteDayStatusService} from '../days/day_status_service.ts';
import {crumbError} from '../flow/test_helpers.ts';
import {SqliteGoalService} from '../goals/goal_service.ts';
import {SqliteLogService} from '../log/log_service.ts';
import {SqliteMetricsService} from './metrics_service.ts';

// The clock stands on 2026-12-27.
const YESTERDAY = '2026-12-26';

function setup() {
  const db = memoryMain();
  const clock = new FixedClock();
  const rules = new ClockDayRules(clock, 'Asia/Kolkata', {
    read: () => ({day_start: '00:00', meal_times: []}),
  });
  const goals = new SqliteGoalService(db);
  const days = new SqliteDayStatusService({db, clock, rules});
  const log = new SqliteLogService(db, clock);
  const metrics = new SqliteMetricsService({db, goals, rules, days});
  const eat = (
    foodDay: string,
    values: NutrientsInput,
    meal: Meal = 'lunch',
  ) => {
    const [entry] = log.add([
      {
        food_day: foodDay,
        eaten_at: null,
        meal,
        name: 'Test Dish',
        amount: null,
        unit: null,
        grams: null,
        nutrients: nutrients(values),
        food_key: null,
        source: 'stated',
        exact_words: null,
        flags: [],
      },
    ]);
    if (entry === undefined) throw new Error('no entry');
    return entry.id;
  };
  const read = (input: Record<string, unknown> = {}) =>
    metrics.read(getMetricsInputSchema.parse(input));
  return {db, goals, days, log, eat, read, rules};
}

/** Counts each run of a statement, also of a statement that is used again. */
function countQueries(db: ReturnType<typeof memoryMain>): () => number {
  let count = 0;
  const prepare = db.prepare.bind(db);
  vi.spyOn(db, 'prepare').mockImplementation((source: string) => {
    const statement = prepare(source);
    for (const method of ['all', 'get', 'iterate'] as const) {
      const run = statement[method].bind(statement);
      Object.assign(statement, {
        [method]: (...args: unknown[]) => {
          count += 1;
          return run(...args);
        },
      });
    }
    return statement;
  });
  return () => count;
}

describe('SqliteMetricsService', () => {
  it('gives the first day of the log, whatever the period is', () => {
    const {db, eat, read} = setup();
    const start = () => read({from: YESTERDAY, to: YESTERDAY}).log_start;
    expect(start()).toEqual({food: null, water: null});
    const first = eat('2026-01-02', {kcal: 100});
    eat('2026-03-04', {kcal: 100});
    db.prepare(
      `INSERT INTO water_entries (id, food_day, ml, created_at, updated_at)
       VALUES ('water:first', '2026-02-03', 250, '', '')`,
    ).run();
    expect(start()).toEqual({food: '2026-01-02', water: '2026-02-03'});
    // A deleted entry does not start the log.
    db.prepare("UPDATE log_entries SET deleted_at = '' WHERE id = ?").run(
      first,
    );
    db.prepare("UPDATE water_entries SET deleted_at = ''").run();
    expect(start()).toEqual({food: '2026-03-04', water: null});
  });

  it('does the same number of queries for 1 day and for 366 days', () => {
    const {db, days, eat, read} = setup();
    for (let i = 0; i < 30; i += 1) {
      eat(addDays(YESTERDAY, -i), {kcal: 100});
    }
    days.set('2026-11-01', 'fast');
    const count = countQueries(db);
    const args = {nutrients: ['kcal', 'no_such_mg'], compare: 'previous'};
    read({...args, from: YESTERDAY, to: YESTERDAY});
    const short = count();
    read({...args, from: addDays(YESTERDAY, -365), to: YESTERDAY});
    // The start of the log (2), entries, water, statuses and goals. The long
    // period has a fast day, so it also looks for the unknown name.
    expect(short).toBe(6);
    expect(count() - short).toBe(7);
  });

  it('reads today one time', () => {
    const {rules, read} = setup();
    const today = vi.spyOn(rules, 'today');
    read({compare: 'previous'});
    expect(today).toHaveBeenCalledTimes(1);
  });

  it('gives null on fast days for a name that no entry has', () => {
    const {days, read} = setup();
    days.set(YESTERDAY, 'fast');
    const result = read({
      nutrients: ['protien_g', 'protein_g', 'potassium_mg'],
    });
    expect(result.nutrients[0]).toMatchObject({
      days_used: 0,
      mean: null,
      median: null,
      at_least: null,
    });
    // A standard name has the true 0 of the fast day.
    expect(result.nutrients[1]).toMatchObject({days_used: 1, mean: 0});
    expect(result.nutrients[2]).toMatchObject({days_used: 1, mean: 0});
  });

  it('gives 0 on a fast day for a micronutrient of an older entry', () => {
    const {days, eat, read} = setup();
    eat('2026-01-05', {micros: {iron_mg: 3}});
    days.set(YESTERDAY, 'fast');
    const result = read({nutrients: ['iron_mg']});
    expect(result.nutrients[0]).toMatchObject({days_used: 1, mean: 0});
  });

  it('gives no total of an unknown name in groups and foods', () => {
    const {days, read} = setup();
    days.set(YESTERDAY, 'fast');
    const nutrient = {nutrients: ['protien_g']};
    const grouped = read({...nutrient, group_by: 'day'});
    expect(grouped.groups).toEqual([
      {
        key: YESTERDAY,
        days: 1,
        values: {protien_g: {mean: null, days_used: 0}},
      },
    ]);
    const foods = read({...nutrient, group_by: 'food'});
    expect(foods.foods?.known_total).toBeNull();
  });

  it('does not use deleted entries', () => {
    const {eat, log, read} = setup();
    eat(YESTERDAY, {kcal: 500});
    log.remove(eat(YESTERDAY, {kcal: 900}));
    const result = read({nutrients: ['kcal']});
    expect(result.nutrients[0]).toMatchObject({days_used: 1, mean: 500});
  });

  it('gives one result for a name that the list has two times', () => {
    const {eat, read} = setup();
    eat(YESTERDAY, {protein_g: 10});
    const twice = {nutrients: ['protein_g', 'protein_g']};
    expect(read(twice).nutrients).toHaveLength(1);
    expect(read({...twice, group_by: 'food'}).foods?.known_total).toBe(10);
  });

  it('gives the percent of energy when the list has no kcal', () => {
    const {eat, read} = setup();
    eat(YESTERDAY, {kcal: 400, protein_g: 25});
    const result = read({nutrients: ['protein_g']});
    // 25 g * 4 kcal of 400 kcal.
    expect(result.nutrients.map(item => item.energy_percent)).toEqual([25]);
  });

  it('adds only goals that are active in the period', () => {
    const {goals, read} = setup();
    const goal = {kind: 'minimum', start_date: '2026-12-01'} as const;
    goals.set([
      // Ends on the first day of the period.
      {...goal, metric: 'potassium_mg', amount: 100},
      {...goal, metric: 'potassium_mg', amount: null, start_date: '2026-12-20'},
      // Ends after the first day of the period.
      {...goal, metric: 'saturated_fat_g', amount: 10},
      {
        ...goal,
        metric: 'saturated_fat_g',
        amount: null,
        start_date: '2026-12-21',
      },
    ]);
    const names = read().nutrients.map(item => item.nutrient);
    expect(names.slice(-2)).toEqual(['water_ml', 'saturated_fat_g']);
    expect(names).not.toContain('potassium_mg');
  });

  it.each([
    ['from after to', {from: YESTERDAY, to: '2026-12-25'}, 'Send a from'],
    ['from after yesterday', {from: '2026-12-27'}, 'send a later to'],
    ['367 days', {from: '2025-12-25'}, 'at most 366 days'],
  ])('refuses %s', (_name, input, message) => {
    const {read} = setup();
    const error = crumbError(() => read(input));
    expect(error?.code).toBe('invalid_input');
    expect(error?.message).toContain(message);
  });
});
