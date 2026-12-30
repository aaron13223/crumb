import type Database from 'better-sqlite3';
import {describe, expect, it, vi} from 'vitest';
import {
  FIXED_NOW,
  FixedClock,
  memoryMain,
  nutrients,
} from '../../../tests/fixtures/core.ts';
import {ClockDayRules} from '../day/day_rules.ts';
import {SqliteDayStatusService} from '../days/day_status_service.ts';
import {newId} from '../db/ids.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {GoalService, NewLogEntry} from '../contracts/log.ts';
import type {Goal} from '../../schemas/log.ts';
import {getLogInputSchema} from '../../schemas/log.ts';
import {SqliteLogService} from '../log/log_service.ts';
import {SqliteHistoryService} from './history_service.ts';

class FakeGoals implements GoalService {
  private stored: Goal[] = [];

  set(goals: readonly Goal[]): void {
    for (const goal of goals) {
      this.stored = this.stored.filter(
        old => old.metric !== goal.metric || old.start_date !== goal.start_date,
      );
      this.stored.push(goal);
    }
  }

  forDay(foodDay: string): Goal[] {
    const latest = new Map<string, Goal>();
    const ordered = [...this.stored].sort((a, b) =>
      a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0,
    );
    for (const goal of ordered) {
      if (goal.start_date <= foodDay) latest.set(goal.metric, goal);
    }
    return [...latest.values()];
  }

  list(): Goal[] {
    return [...this.stored];
  }
}

function codeOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof CrumbError ? error.code : undefined;
  }
  return undefined;
}

function food(
  name: string,
  foodDay: string,
  changes: Partial<NewLogEntry> = {},
): NewLogEntry {
  return {
    food_day: foodDay,
    eaten_at: `${foodDay}T12:00:00+05:30`,
    meal: 'lunch',
    name,
    amount: 1,
    unit: 'serving',
    grams: 100,
    nutrients: nutrients(),
    food_key: null,
    source: 'stated',
    exact_words: null,
    flags: [],
    ...changes,
  };
}

function addWater(
  db: Database.Database,
  foodDay: string,
  ml: number,
  options: {eatenAt?: string | null; deleted?: boolean} = {},
): string {
  const id = newId('water');
  const now = new Date(FIXED_NOW).toISOString();
  db.prepare(
    `INSERT INTO water_entries
     (id, food_day, eaten_at, ml, exact_words, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    foodDay,
    options.eatenAt ?? null,
    ml,
    'water',
    now,
    now,
    options.deleted === true ? now : null,
  );
  return id;
}

function setup(): {
  db: Database.Database;
  clock: FixedClock;
  goals: FakeGoals;
  foodLog: SqliteLogService;
  history: SqliteHistoryService;
} {
  const db = memoryMain();
  const clock = new FixedClock();
  const goals = new FakeGoals();
  const rules = new ClockDayRules(clock, 'Asia/Kolkata');
  return {
    db,
    clock,
    goals,
    foodLog: new SqliteLogService(db, clock),
    history: new SqliteHistoryService({
      db,
      goals,
      rules,
      days: new SqliteDayStatusService({db, clock, rules}),
    }),
  };
}

describe('SqliteHistoryService.read meal subtotals', () => {
  it('adds meal subtotals to read days and leaves day() without them', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Egg', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: '2026-12-27T08:00:00+05:30',
        nutrients: nutrients({kcal: 100}),
      }),
      food('Dal', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T12:00:00+05:30',
        nutrients: nutrients({kcal: 200}),
      }),
    ]);

    const entriesView = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'entries'}),
    );
    const dayView = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'day'}),
    );
    expect(entriesView.days[0]?.meals).toHaveLength(2);
    expect(entriesView.days[0]?.meals).toEqual(dayView.days[0]?.meals);
    expect(entriesView.days[0]?.meals.map(block => block.meal)).toEqual([
      'breakfast',
      'lunch',
    ]);
    expect(history.day('2026-12-27')).not.toHaveProperty('meals');
  });

  it('orders timed blocks by first time and sums known values with missing names', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Egg', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: '2026-12-27T08:00:00+05:30',
        nutrients: nutrients({kcal: 100, protein_g: 10}),
      }),
      food('Toast', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: '2026-12-27T08:30:00+05:30',
        nutrients: nutrients({kcal: 50}),
      }),
      food('Apple', '2026-12-27', {
        meal: 'snack',
        eaten_at: '2026-12-27T11:00:00+05:30',
        nutrients: nutrients({kcal: 80}),
      }),
      food('Dal', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T12:00:00+05:30',
        nutrients: nutrients({kcal: 200}),
      }),
      food('Rice', '2026-12-27', {
        meal: 'dinner',
        eaten_at: '2026-12-27T13:30:00+05:30',
        nutrients: nutrients(),
      }),
    ]);

    const result = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'entries'}),
    );
    const day = result.days[0];
    expect(day?.entry_count).toBe(5);
    expect(day?.meals.map(block => block.meal)).toEqual([
      'breakfast',
      'snack',
      'lunch',
      'dinner',
    ]);
    expect(day?.meals[0]).toMatchObject({
      meal: 'breakfast',
      entry_count: 2,
      first_eaten_at: '2026-12-27T08:00:00+05:30',
      last_eaten_at: '2026-12-27T08:30:00+05:30',
    });
    expect(day?.meals[0]?.total.nutrients.kcal).toBe(150);
    expect(day?.meals[0]?.total.nutrients.protein_g).toBe(10);
    expect(day?.meals[0]?.total.missing).toContainEqual({
      nutrient: 'protein_g',
      names: ['Toast'],
    });
    expect(day?.meals[1]?.total.nutrients.kcal).toBe(80);
    expect(day?.meals[2]?.total.nutrients.kcal).toBe(200);
    expect(day?.meals[3]?.total.nutrients.kcal).toBeNull();
    expect(day?.meals[3]?.total.missing).toContainEqual({
      nutrient: 'kcal',
      names: ['Rice'],
    });
    const count = day?.meals.reduce((sum, block) => sum + block.entry_count, 0);
    expect(count).toBe(day?.entry_count);
  });

  it('splits snack blocks around other meals and keeps other meals whole', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Breakfast early', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: '2026-12-27T08:00:00+05:30',
      }),
      food('Snack morning', '2026-12-27', {
        meal: 'snack',
        eaten_at: '2026-12-27T09:00:00+05:30',
      }),
      food('Breakfast late', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: '2026-12-27T10:30:00+05:30',
      }),
      food('Lunch', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T12:00:00+05:30',
      }),
      food('Snack afternoon', '2026-12-27', {
        meal: 'snack',
        eaten_at: '2026-12-27T13:00:00+05:30',
      }),
      food('Snack afternoon 2', '2026-12-27', {
        meal: 'snack',
        eaten_at: '2026-12-27T13:30:00+05:30',
      }),
      food('Dinner', '2026-12-27', {
        meal: 'dinner',
        eaten_at: '2026-12-27T19:00:00+05:30',
      }),
    ]);

    const result = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'entries'}),
    );
    const day = result.days[0];
    expect(day?.meals.map(block => block.meal)).toEqual([
      'breakfast',
      'snack',
      'lunch',
      'snack',
      'dinner',
    ]);
    expect(day?.meals[0]).toMatchObject({
      entry_count: 2,
      first_eaten_at: '2026-12-27T08:00:00+05:30',
      last_eaten_at: '2026-12-27T10:30:00+05:30',
    });
    expect(day?.meals[1]).toMatchObject({
      entry_count: 1,
      first_eaten_at: '2026-12-27T09:00:00+05:30',
      last_eaten_at: '2026-12-27T09:00:00+05:30',
    });
    expect(day?.meals[3]).toMatchObject({
      entry_count: 2,
      first_eaten_at: '2026-12-27T13:00:00+05:30',
      last_eaten_at: '2026-12-27T13:30:00+05:30',
    });
    const count = day?.meals.reduce((sum, block) => sum + block.entry_count, 0);
    expect(count).toBe(day?.entry_count);
  });

  it('keeps snack entries together when no other meal is between them', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Snack A', '2026-12-27', {
        meal: 'snack',
        eaten_at: '2026-12-27T11:00:00+05:30',
      }),
      food('Snack B', '2026-12-27', {
        meal: 'snack',
        eaten_at: '2026-12-27T11:30:00+05:30',
      }),
      food('Lunch', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T12:00:00+05:30',
      }),
    ]);

    const result = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'entries'}),
    );
    const meals = result.days[0]?.meals ?? [];
    expect(meals.map(block => block.meal)).toEqual(['snack', 'lunch']);
    expect(meals[0]).toMatchObject({
      entry_count: 2,
      first_eaten_at: '2026-12-27T11:00:00+05:30',
      last_eaten_at: '2026-12-27T11:30:00+05:30',
    });
  });

  it('keeps timed and untimed entries of the same meal in separate blocks', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Timed breakfast', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: '2026-12-27T08:00:00+05:30',
        nutrients: nutrients({kcal: 100}),
      }),
      food('Untimed breakfast', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: null,
        nutrients: nutrients({kcal: 50}),
      }),
      food('Timed lunch', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T12:00:00+05:30',
        nutrients: nutrients({kcal: 200}),
      }),
      food('Untimed lunch', '2026-12-27', {
        meal: 'lunch',
        eaten_at: null,
        nutrients: nutrients({kcal: 25}),
      }),
      food('Untimed snack', '2026-12-27', {
        meal: 'snack',
        eaten_at: null,
        nutrients: nutrients({kcal: 10}),
      }),
    ]);

    const result = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'entries'}),
    );
    const day = result.days[0];
    expect(day?.meals.map(block => block.meal)).toEqual([
      'breakfast',
      'breakfast',
      'lunch',
      'lunch',
      'snack',
    ]);
    expect(day?.meals[0]).toMatchObject({
      entry_count: 1,
      first_eaten_at: '2026-12-27T08:00:00+05:30',
      last_eaten_at: '2026-12-27T08:00:00+05:30',
    });
    expect(day?.meals[1]).toMatchObject({
      entry_count: 1,
      first_eaten_at: null,
      last_eaten_at: null,
    });
    expect(day?.meals[1]?.total.nutrients.kcal).toBe(50);
    expect(day?.meals[2]).toMatchObject({
      entry_count: 1,
      first_eaten_at: '2026-12-27T12:00:00+05:30',
      last_eaten_at: '2026-12-27T12:00:00+05:30',
    });
    expect(day?.meals[3]).toMatchObject({
      entry_count: 1,
      first_eaten_at: null,
      last_eaten_at: null,
    });
    expect(day?.meals[4]).toMatchObject({
      meal: 'snack',
      entry_count: 1,
      first_eaten_at: null,
      last_eaten_at: null,
    });
    const count = day?.meals.reduce((sum, block) => sum + block.entry_count, 0);
    expect(count).toBe(day?.entry_count);
  });

  it('places untimed blocks by MEALS after timed blocks of the same or an earlier meal', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Untimed snack', '2026-12-27', {
        meal: 'snack',
        eaten_at: null,
      }),
      food('Dinner', '2026-12-27', {
        meal: 'dinner',
        eaten_at: '2026-12-27T20:00:00+05:30',
      }),
      food('Untimed lunch', '2026-12-27', {
        meal: 'lunch',
        eaten_at: null,
      }),
      food('Breakfast', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: '2026-12-27T08:00:00+05:30',
      }),
      food('Untimed breakfast', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: null,
      }),
    ]);

    const result = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'entries'}),
    );
    const meals = result.days[0]?.meals ?? [];
    expect(meals.map(block => block.meal)).toEqual([
      'breakfast',
      'breakfast',
      'lunch',
      'snack',
      'dinner',
    ]);
    expect(meals.map(block => block.first_eaten_at)).toEqual([
      '2026-12-27T08:00:00+05:30',
      null,
      null,
      null,
      '2026-12-27T20:00:00+05:30',
    ]);
  });

  it('orders a day with only untimed entries by MEALS and keeps one block per meal', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Dinner', '2026-12-27', {
        meal: 'dinner',
        eaten_at: null,
        nutrients: nutrients({kcal: 400}),
      }),
      food('Snack', '2026-12-27', {
        meal: 'snack',
        eaten_at: null,
        nutrients: nutrients({kcal: 40}),
      }),
      food('Breakfast A', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: null,
        nutrients: nutrients({kcal: 60}),
      }),
      food('Breakfast B', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: null,
        nutrients: nutrients({kcal: 40}),
      }),
      food('Lunch', '2026-12-27', {
        meal: 'lunch',
        eaten_at: null,
        nutrients: nutrients({kcal: 200}),
      }),
    ]);

    const result = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'entries'}),
    );
    const meals = result.days[0]?.meals ?? [];
    expect(meals.map(block => block.meal)).toEqual([
      'breakfast',
      'lunch',
      'snack',
      'dinner',
    ]);
    expect(meals.every(block => block.first_eaten_at === null)).toBe(true);
    expect(meals.every(block => block.last_eaten_at === null)).toBe(true);
    expect(meals.map(block => block.entry_count)).toEqual([2, 1, 1, 1]);
    expect(meals.map(block => block.total.nutrients.kcal)).toEqual([
      100, 200, 40, 400,
    ]);
  });

  it('compares real instants across offsets and returns the original time text', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Late text, early instant', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T12:00:00+05:30',
      }),
      food('Early text, late instant', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T07:00:00Z',
      }),
    ]);

    const result = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'entries'}),
    );
    const meals = result.days[0]?.meals ?? [];
    expect(meals).toHaveLength(1);
    expect(meals[0]).toMatchObject({
      first_eaten_at: '2026-12-27T12:00:00+05:30',
      last_eaten_at: '2026-12-27T07:00:00Z',
    });
  });

  it('uses real instants to split snacks across different offsets', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Snack early', '2026-12-27', {
        meal: 'snack',
        eaten_at: '2026-12-27T12:00:00+05:30',
      }),
      food('Lunch', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T07:00:00Z',
      }),
      food('Snack late', '2026-12-27', {
        meal: 'snack',
        eaten_at: '2026-12-27T13:00:00+05:30',
      }),
    ]);

    const result = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'entries'}),
    );
    const meals = result.days[0]?.meals ?? [];
    expect(meals.map(block => block.meal)).toEqual(['snack', 'lunch', 'snack']);
    expect(meals[0]?.entry_count).toBe(1);
    expect(meals[2]?.entry_count).toBe(1);
  });

  it('keeps an untimed snack block separate from split timed snack blocks', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Snack early', '2026-12-27', {
        meal: 'snack',
        eaten_at: '2026-12-27T09:00:00+05:30',
      }),
      food('Lunch', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T12:00:00+05:30',
      }),
      food('Snack late', '2026-12-27', {
        meal: 'snack',
        eaten_at: '2026-12-27T13:00:00+05:30',
      }),
      food('Snack unknown', '2026-12-27', {
        meal: 'snack',
        eaten_at: null,
      }),
    ]);

    const result = history.read(
      getLogInputSchema.parse({from: '2026-12-27', view: 'entries'}),
    );
    const meals = result.days[0]?.meals ?? [];
    expect(meals.map(block => block.meal)).toEqual([
      'snack',
      'lunch',
      'snack',
      'snack',
    ]);
    expect(meals[3]).toMatchObject({
      first_eaten_at: null,
      last_eaten_at: null,
      entry_count: 1,
    });
  });

  it('does not change subtotals with filters, a limit or a cursor', () => {
    const {foodLog, history} = setup();
    const foodDay = '2026-12-27';
    foodLog.add([
      food('Egg', foodDay, {
        meal: 'breakfast',
        eaten_at: `${foodDay}T08:00:00+05:30`,
        food_key: 'own:testfood01',
        nutrients: nutrients({kcal: 100}),
      }),
      food('Dal', foodDay, {
        meal: 'lunch',
        eaten_at: `${foodDay}T12:00:00+05:30`,
        food_key: 'own:testfood02',
        nutrients: nutrients({kcal: 200}),
      }),
      food('Rice', foodDay, {
        meal: 'lunch',
        eaten_at: `${foodDay}T12:30:00+05:30`,
        food_key: 'own:testfood03',
        nutrients: nutrients({kcal: 50}),
      }),
      food('Apple', foodDay, {
        meal: 'snack',
        eaten_at: `${foodDay}T16:00:00+05:30`,
        food_key: 'own:testfood04',
        nutrients: nutrients({kcal: 80}),
      }),
    ]);

    const base = history.read(
      getLogInputSchema.parse({from: foodDay, to: foodDay}),
    );
    const expectedMeals = base.days[0]?.meals;
    expect(base.days[0]?.entry_count).toBe(4);
    expect(expectedMeals).toHaveLength(3);

    const byMeal = history.read(
      getLogInputSchema.parse({from: foodDay, to: foodDay, meal: 'lunch'}),
    );
    expect(byMeal.entries).toHaveLength(2);
    expect(byMeal.days[0]?.entry_count).toBe(4);
    expect(byMeal.days[0]?.meals).toEqual(expectedMeals);

    const byKey = history.read(
      getLogInputSchema.parse({
        from: foodDay,
        to: foodDay,
        food_key: 'own:testfood02',
      }),
    );
    expect(byKey.entries).toHaveLength(1);
    expect(byKey.days[0]?.meals).toEqual(expectedMeals);

    const byText = history.read(
      getLogInputSchema.parse({from: foodDay, to: foodDay, text: 'dal'}),
    );
    expect(byText.entries).toHaveLength(1);
    expect(byText.days[0]?.meals).toEqual(expectedMeals);

    const page1 = history.read(
      getLogInputSchema.parse({from: foodDay, to: foodDay, limit: 1}),
    );
    expect(page1.entries).toHaveLength(1);
    expect(page1.days[0]?.meals).toEqual(expectedMeals);
    expect(page1.next_cursor).not.toBeNull();

    const page2 = history.read(
      getLogInputSchema.parse({
        from: foodDay,
        to: foodDay,
        limit: 1,
        cursor: page1.next_cursor ?? undefined,
      }),
    );
    expect(page2.entries).toHaveLength(1);
    expect(page2.days[0]?.meals).toEqual(expectedMeals);
  });

  it('does not change subtotals with deleted entries', () => {
    const {foodLog, history} = setup();
    const foodDay = '2026-12-27';
    const [, , removed] = foodLog.add([
      food('Breakfast', foodDay, {
        meal: 'breakfast',
        eaten_at: `${foodDay}T08:00:00+05:30`,
        nutrients: nutrients({kcal: 100}),
      }),
      food('Live lunch', foodDay, {
        meal: 'lunch',
        eaten_at: `${foodDay}T12:00:00+05:30`,
        nutrients: nutrients({kcal: 200}),
      }),
      food('Removed lunch', foodDay, {
        meal: 'lunch',
        eaten_at: `${foodDay}T13:00:00+05:30`,
        nutrients: nutrients({kcal: 400}),
      }),
      food('Snack', foodDay, {
        meal: 'snack',
        eaten_at: `${foodDay}T16:00:00+05:30`,
        nutrients: nutrients({kcal: 80}),
      }),
    ]);
    foodLog.remove(removed?.['id'] ?? '');

    const live = history.read(
      getLogInputSchema.parse({from: foodDay, to: foodDay}),
    );
    const liveMeals = live.days[0]?.meals;
    expect(live.days[0]?.entry_count).toBe(3);
    expect(liveMeals).toHaveLength(3);

    const withDeleted = history.read(
      getLogInputSchema.parse({
        from: foodDay,
        to: foodDay,
        include_deleted: true,
      }),
    );
    expect(withDeleted.entries).toHaveLength(4);
    expect(withDeleted.days[0]?.entry_count).toBe(3);
    expect(withDeleted.days[0]?.meals).toEqual(liveMeals);

    const deletedLunch = history.read(
      getLogInputSchema.parse({
        from: foodDay,
        to: foodDay,
        meal: 'lunch',
        include_deleted: true,
      }),
    );
    expect(deletedLunch.entries).toHaveLength(2);
    expect(deletedLunch.days[0]?.entry_count).toBe(3);
    expect(deletedLunch.days[0]?.meals).toEqual(liveMeals);
  });

  it('returns no meal blocks for an empty or water-only day', () => {
    const {db, foodLog, history} = setup();
    const foodDay = '2026-12-27';
    addWater(db, foodDay, 250);
    expect(
      history.read(getLogInputSchema.parse({from: foodDay, to: foodDay}))
        .days[0]?.meals,
    ).toEqual([]);
    expect(
      history.read(
        getLogInputSchema.parse({from: foodDay, to: foodDay, view: 'day'}),
      ).days[0]?.meals,
    ).toEqual([]);
    foodLog.add([food('Egg', foodDay)]);
    expect(
      history.read(getLogInputSchema.parse({from: '2026-12-28'})).days,
    ).toEqual([]);
  });

  it('does not add SQL queries for each day when it already has the rows', () => {
    function countQueries(dayCount: number, view: 'entries' | 'day'): number {
      const {db, foodLog, history} = setup();
      const items: NewLogEntry[] = [];
      for (let index = 0; index < dayCount; index++) {
        const foodDay = `2026-12-${String(20 + index)}`;
        items.push(
          food(`Food ${index}`, foodDay, {
            nutrients: nutrients({kcal: 100}),
          }),
        );
      }
      foodLog.add(items);
      const spy = vi.spyOn(db, 'prepare');
      try {
        history.read(
          getLogInputSchema.parse({
            from: '2026-12-20',
            to: `2026-12-${String(19 + dayCount)}`,
            view,
          }),
        );
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    }

    expect(countQueries(4, 'entries')).toBe(countQueries(2, 'entries'));
    expect(countQueries(4, 'day')).toBe(countQueries(2, 'day'));
  });
});

describe('SqliteHistoryService.day', () => {
  it('sums nutrients, names missing entries, reads water and goals, and knows an empty day', () => {
    const {db, goals, foodLog, history} = setup();
    goals.set([
      {
        metric: 'kcal',
        kind: 'target',
        amount: 2000,
        start_date: '2026-12-01',
      },
    ]);
    foodLog.add([
      food('Egg', '2026-12-27', {
        nutrients: nutrients({kcal: 100, micros: {iron_mg: 1}}),
      }),
      food('Dal', '2026-12-27', {
        nutrients: nutrients({kcal: 150, protein_g: 10}),
      }),
    ]);

    expect(history.day('2026-12-27').water_ml).toBeNull();
    addWater(db, '2026-12-27', 250);
    addWater(db, '2026-12-27', 500);
    addWater(db, '2026-12-27', 900, {deleted: true});

    const summary = history.day('2026-12-27');
    expect(summary.entry_count).toBe(2);
    expect(summary.total.nutrients.kcal).toBe(250);
    expect(summary.total.nutrients.protein_g).toBe(10);
    expect(summary.total.nutrients.carbs_g).toBeNull();
    expect(summary.total.nutrients.micros).toEqual({iron_mg: 1});
    expect(summary.total.missing).toContainEqual({
      nutrient: 'protein_g',
      names: ['Egg'],
    });
    expect(summary.water_ml).toBe(750);
    expect(summary.goals).toEqual([
      {
        metric: 'kcal',
        kind: 'target',
        amount: 2000,
        start_date: '2026-12-01',
      },
    ]);

    const empty = history.day('2026-12-26');
    expect(empty.entry_count).toBe(0);
    expect(empty.total.nutrients.kcal).toBeNull();
    expect(empty.total.nutrients.protein_g).toBeNull();
    expect(empty.total.missing).toEqual([]);
    expect(empty.water_ml).toBeNull();
  });

  it('does not change an old day when a new goal starts today', () => {
    const {goals, history} = setup();
    goals.set([
      {
        metric: 'kcal',
        kind: 'target',
        amount: 2000,
        start_date: '2026-12-01',
      },
    ]);
    goals.set([
      {
        metric: 'kcal',
        kind: 'target',
        amount: 1800,
        start_date: '2026-12-27',
      },
    ]);
    expect(history.day('2026-12-20').goals[0]?.amount).toBe(2000);
    expect(history.day('2026-12-27').goals[0]?.amount).toBe(1800);
  });

  it('excludes deleted food and water from day totals', () => {
    const {db, foodLog, history} = setup();
    const [saved] = foodLog.add([
      food('Dal', '2026-12-27', {nutrients: nutrients({kcal: 100})}),
    ]);
    foodLog.remove(saved?.['id'] ?? '');
    addWater(db, '2026-12-27', 250, {deleted: true});
    const summary = history.day('2026-12-27');
    expect(summary.entry_count).toBe(0);
    expect(summary.total.nutrients.kcal).toBeNull();
    expect(summary.water_ml).toBeNull();
  });
});

describe('SqliteHistoryService.read validation', () => {
  it('defaults from to today and to to from', () => {
    const {history} = setup();
    const result = history.read(getLogInputSchema.parse({}));
    expect(result.from).toBe('2026-12-27');
    expect(result.to).toBe('2026-12-27');
  });

  it('rejects a reversed range and a range over 366 days', () => {
    const {history} = setup();
    expect(
      codeOf(() =>
        history.read(
          getLogInputSchema.parse({
            from: '2026-12-28',
            to: '2026-12-27',
          }),
        ),
      ),
    ).toBe('invalid_input');
    expect(
      codeOf(() =>
        history.read(
          getLogInputSchema.parse({from: '2025-01-01', to: '2026-01-02'}),
        ),
      ),
    ).toBe('invalid_input');
    expect(
      history.read(
        getLogInputSchema.parse({from: '2025-01-01', to: '2026-01-01'}),
      ).to,
    ).toBe('2026-01-01');
  });

  it('rejects filters with non-entries views', () => {
    const {history} = setup();
    for (const view of ['day', 'week', 'month'] as const) {
      expect(
        codeOf(() =>
          history.read(
            getLogInputSchema.parse({
              from: '2026-12-27',
              to: '2026-12-27',
              view,
              meal: 'lunch',
            }),
          ),
        ),
      ).toBe('invalid_input');
      expect(
        codeOf(() =>
          history.read(
            getLogInputSchema.parse({
              from: '2026-12-27',
              to: '2026-12-27',
              view,
              food_key: 'demo:2',
            }),
          ),
        ),
      ).toBe('invalid_input');
      expect(
        codeOf(() =>
          history.read(
            getLogInputSchema.parse({
              from: '2026-12-27',
              to: '2026-12-27',
              view,
              text: 'dal',
            }),
          ),
        ),
      ).toBe('invalid_input');
    }
  });

  it('rejects a bad cursor', () => {
    const {history} = setup();
    expect(
      codeOf(() =>
        history.read(
          getLogInputSchema.parse({
            from: '2026-12-27',
            to: '2026-12-27',
            cursor: 'not-a-cursor',
          }),
        ),
      ),
    ).toBe('invalid_input');
    const malformed = Buffer.from('{}', 'utf8').toString('base64url');
    expect(
      codeOf(() =>
        history.read(
          getLogInputSchema.parse({
            from: '2026-12-27',
            to: '2026-12-27',
            cursor: malformed,
          }),
        ),
      ),
    ).toBe('invalid_input');
  });
});

describe('SqliteHistoryService.read entries', () => {
  it('filters by meal, food key and text, ignoring case and accents but not wildcards', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('Café Bowl', '2026-12-27', {
        meal: 'breakfast',
        exact_words: 'morning café',
        food_key: 'own:testfood01',
      }),
      food('100% Juice', '2026-12-27', {
        meal: 'lunch',
        exact_words: 'literal 100%',
        food_key: 'own:testfood02',
      }),
      food('1000', '2026-12-27', {
        meal: 'lunch',
        food_key: 'own:testfood03',
      }),
      food('a_b', '2026-12-27', {
        meal: 'snack',
        exact_words: 'under_score',
        food_key: 'own:testfood04',
      }),
      food('axb', '2026-12-27', {
        meal: 'snack',
        food_key: 'own:testfood05',
      }),
    ]);

    const byMeal = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        meal: 'lunch',
      }),
    );
    expect(byMeal.entries.map(item => item.name).sort()).toEqual([
      '100% Juice',
      '1000',
    ]);

    const byKey = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        food_key: 'own:testfood02',
      }),
    );
    expect(byKey.entries.map(item => item.name)).toEqual(['100% Juice']);

    const byAccent = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        text: 'CAFE',
      }),
    );
    expect(byAccent.entries.map(item => item.name)).toEqual(['Café Bowl']);

    const byExactWords = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        text: 'MORNING',
      }),
    );
    expect(byExactWords.entries.map(item => item.name)).toEqual(['Café Bowl']);

    const percent = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        text: '100%',
      }),
    );
    expect(percent.entries.map(item => item.name)).toEqual(['100% Juice']);

    const underscore = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        text: 'a_b',
      }),
    );
    expect(underscore.entries.map(item => item.name)).toEqual(['a_b']);

    const justUnderscore = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        text: '_',
      }),
    );
    expect(justUnderscore.entries.map(item => item.name)).toEqual(['a_b']);
  });

  it('includes deleted entries only when asked and keeps full-day totals free of them', () => {
    const {foodLog, history} = setup();
    const [kept, removed, liveLunch] = foodLog.add([
      food('Kept', '2026-12-27', {
        meal: 'breakfast',
        nutrients: nutrients({kcal: 100}),
      }),
      food('Removed', '2026-12-27', {
        meal: 'lunch',
        nutrients: nutrients({kcal: 400}),
      }),
      food('Live lunch', '2026-12-27', {
        meal: 'lunch',
        nutrients: nutrients({kcal: 50}),
      }),
    ]);
    foodLog.remove(removed?.['id'] ?? '');

    const live = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        meal: 'lunch',
      }),
    );
    expect(live.entries.map(item => item.id)).toEqual([liveLunch?.['id']]);
    expect(live.days[0]?.entry_count).toBe(2);
    expect(live.days[0]?.total.nutrients.kcal).toBe(150);

    const all = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        include_deleted: true,
        meal: 'lunch',
      }),
    );
    expect(all.entries.map(item => item.id).sort()).toEqual(
      [removed?.['id'], liveLunch?.['id']].sort(),
    );
    expect(all.days[0]?.entry_count).toBe(2);
    expect(all.days[0]?.total.nutrients.kcal).toBe(150);
    expect(kept?.['id']).toBeTruthy();
  });

  it('sorts food entries by day, meal and real time', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('day2-dinner', '2026-12-28', {
        meal: 'dinner',
        eaten_at: '2026-12-28T19:00:00+05:30',
      }),
      food('day1-lunch-late', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T08:00:00Z',
      }),
      food('day1-lunch-early', '2026-12-27', {
        meal: 'lunch',
        eaten_at: '2026-12-27T12:00:00+05:30',
      }),
      food('day1-breakfast', '2026-12-27', {
        meal: 'breakfast',
        eaten_at: '2026-12-27T07:00:00+05:30',
      }),
    ]);
    const result = history.read(
      getLogInputSchema.parse({from: '2026-12-27', to: '2026-12-28'}),
    );
    expect(result.entries.map(item => item.name)).toEqual([
      'day1-breakfast',
      'day1-lunch-early',
      'day1-lunch-late',
      'day2-dinner',
    ]);
  });

  it('pages with a stable cursor, includes full day totals, and does not repeat water', () => {
    const {db, clock, foodLog, history} = setup();
    const base = Date.parse('2026-12-27T12:00:00+05:30');
    const ids: string[] = [];
    for (let i = 0; i < 250; i++) {
      clock.set(new Date(base + i * 1000).toISOString());
      const [saved] = foodLog.add([
        food(`Entry ${i}`, '2026-12-27', {
          eaten_at: new Date(base + i * 1000).toISOString(),
          nutrients: nutrients({kcal: 1}),
        }),
      ]);
      if (saved !== undefined) ids.push(saved.id);
    }
    addWater(db, '2026-12-27', 250);

    const page1 = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        limit: 100,
      }),
    );
    expect(page1.entries).toHaveLength(100);
    expect(page1.next_cursor).not.toBeNull();
    expect(page1.water).toHaveLength(1);
    expect(page1.days[0]?.entry_count).toBe(250);

    clock.set('2026-12-27T15:00:00+05:30');
    const [inserted] = foodLog.add([
      food('Inserted in the middle', '2026-12-27', {
        eaten_at: new Date(base + 40 * 1000).toISOString(),
        nutrients: nutrients({kcal: 1}),
      }),
    ]);
    expect(inserted).toBeDefined();

    const page2 = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        limit: 100,
        cursor: page1.next_cursor ?? undefined,
      }),
    );
    const page3 = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        limit: 100,
        cursor: page2.next_cursor ?? undefined,
      }),
    );

    expect(page2.entries).toHaveLength(100);
    expect(page3.entries).toHaveLength(50);
    expect(page3.next_cursor).toBeNull();
    expect(page2.water).toEqual([]);
    expect(page3.water).toEqual([]);
    expect(page2.days[0]?.entry_count).toBe(251);
    const seen = [...page1.entries, ...page2.entries, ...page3.entries].map(
      item => item.id,
    );
    expect(new Set(seen).size).toBe(250);
    expect(seen.sort()).toEqual([...ids].sort());
  });

  it('pages entries that share the same day, meal and time without duplicates', () => {
    const {foodLog, history} = setup();
    foodLog.add([
      food('A', '2026-12-27', {eaten_at: null}),
      food('B', '2026-12-27', {eaten_at: null}),
      food('C', '2026-12-27', {eaten_at: null}),
    ]);
    const page1 = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        limit: 2,
      }),
    );
    const page2 = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-27',
        limit: 2,
        cursor: page1.next_cursor ?? undefined,
      }),
    );
    expect(page1.entries).toHaveLength(2);
    expect(page2.entries).toHaveLength(1);
    expect(page2.next_cursor).toBeNull();
    const ids = [...page1.entries, ...page2.entries].map(item => item.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('includes water-only days when there is no filter', () => {
    const {db, foodLog, history} = setup();
    foodLog.add([
      food('Dal', '2026-12-27', {nutrients: nutrients({kcal: 100})}),
    ]);
    addWater(db, '2026-12-27', 250);
    addWater(db, '2026-12-28', 400);

    const unfiltered = history.read(
      getLogInputSchema.parse({from: '2026-12-27', to: '2026-12-28'}),
    );
    expect(unfiltered.entries).toHaveLength(1);
    expect(unfiltered.days.map(day => day.food_day)).toEqual([
      '2026-12-27',
      '2026-12-28',
    ]);
    expect(unfiltered.days[1]?.entry_count).toBe(0);
    expect(unfiltered.days[1]?.water_ml).toBe(400);
    expect(unfiltered.water.map(item => item.food_day)).toEqual([
      '2026-12-27',
      '2026-12-28',
    ]);

    const filtered = history.read(
      getLogInputSchema.parse({
        from: '2026-12-27',
        to: '2026-12-28',
        text: 'dal',
      }),
    );
    expect(filtered.days.map(day => day.food_day)).toEqual(['2026-12-27']);
  });
});

/** A time after all the days of the average tests. */
const LATER = '2027-01-10T12:00:00+05:30';

describe('SqliteHistoryService averages', () => {
  function seedAverages(): ReturnType<typeof setup> {
    const setupResult = setup();
    const {db, clock, foodLog} = setupResult;
    // All the days of this data are in the past.
    clock.set(LATER);
    foodLog.add([
      food('A', '2026-12-28', {
        nutrients: nutrients({
          kcal: 100,
          micros: {iron_mg: 2},
        }),
      }),
      food('B', '2026-12-29', {
        nutrients: nutrients({
          kcal: 200,
          protein_g: 10,
          micros: {iron_mg: 4},
        }),
      }),
      food('C', '2026-12-30', {nutrients: nutrients()}),
      food('D', '2027-01-01', {
        nutrients: nutrients({kcal: 300, protein_g: 20}),
      }),
    ]);
    addWater(db, '2026-12-31', 500);
    return setupResult;
  }

  it('averages by day, keeps missing days, and leaves entries and water empty', () => {
    const {history} = seedAverages();
    const result = history.read(
      getLogInputSchema.parse({
        from: '2026-12-28',
        to: '2027-01-01',
        view: 'day',
      }),
    );
    expect(result.entries).toEqual([]);
    expect(result.water).toEqual([]);
    expect(result.days.map(day => day.food_day)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
    ]);
    expect(result.averages).toHaveLength(5);

    const dec28 = result.averages[0];
    expect(dec28?.days_with_food).toBe(1);
    expect(dec28?.average.kcal).toBe(100);
    expect(dec28?.average.protein_g).toBeNull();
    expect(dec28?.incomplete).toContainEqual({
      nutrient: 'protein_g',
      days: ['2026-12-28'],
    });

    const dec30 = result.averages[2];
    expect(dec30?.days_with_food).toBe(1);
    expect(dec30?.average.kcal).toBeNull();
    expect(dec30?.incomplete).toContainEqual({
      nutrient: 'kcal',
      days: ['2026-12-30'],
    });

    const dec31 = result.averages[3];
    expect(dec31?.days_with_food).toBe(0);
    expect(dec31?.days_with_water).toBe(1);
    expect(dec31?.average.kcal).toBeNull();
    expect(dec31?.water_ml).toBe(500);
    expect(result.days[3]?.entry_count).toBe(0);
    expect(result.days[3]?.water_ml).toBe(500);
  });

  it('averages a nutrient over days with a known value and reports incomplete days', () => {
    const {history} = seedAverages();
    const result = history.read(
      getLogInputSchema.parse({
        from: '2026-12-28',
        to: '2026-12-31',
        view: 'week',
      }),
    );
    expect(result.entries).toEqual([]);
    expect(result.water).toEqual([]);
    expect(result.days).toEqual([]);
    expect(result.averages).toHaveLength(1);
    const period = result.averages[0];
    expect(period).toMatchObject({
      from: '2026-12-28',
      to: '2026-12-31',
      days_with_food: 3,
      days_with_water: 1,
      water_ml: 500,
    });
    expect(period?.average.kcal).toBe(150);
    expect(period?.average.protein_g).toBe(10);
    expect(period?.average.micros).toEqual({iron_mg: 3});
    expect(period?.incomplete).toContainEqual({
      nutrient: 'kcal',
      days: ['2026-12-30'],
    });
    expect(period?.incomplete).toContainEqual({
      nutrient: 'protein_g',
      days: ['2026-12-28', '2026-12-30'],
    });
  });

  it('leaves out a day with an unknown kcal value and lists it', () => {
    const {clock, foodLog, history} = setup();
    clock.set(LATER);
    foodLog.add([
      food('known', '2026-12-28', {
        meal: 'lunch',
        nutrients: nutrients({kcal: 100}),
      }),
      food('missing', '2026-12-28', {
        meal: 'dinner',
        nutrients: nutrients(),
      }),
      food('other', '2026-12-29', {
        meal: 'lunch',
        nutrients: nutrients({kcal: 200}),
      }),
    ]);
    const result = history.read(
      getLogInputSchema.parse({
        from: '2026-12-28',
        to: '2026-12-29',
        view: 'week',
      }),
    );
    const period = result.averages[0];
    expect(period?.days_with_food).toBe(2);
    expect(period?.average.kcal).toBe(200);
    expect(period?.days_used['kcal']).toBe(1);
    expect(period?.incomplete).toContainEqual({
      nutrient: 'kcal',
      days: ['2026-12-28'],
    });
  });

  it('finds Monday to Sunday weeks across a new year and cuts periods to the range', () => {
    const {history} = seedAverages();
    const fullWeek = history.read(
      getLogInputSchema.parse({
        from: '2026-12-28',
        to: '2027-01-03',
        view: 'week',
      }),
    );
    expect(fullWeek.averages).toHaveLength(1);
    expect(fullWeek.averages[0]).toMatchObject({
      from: '2026-12-28',
      to: '2027-01-03',
      days_with_food: 4,
      days_with_water: 1,
    });
    expect(fullWeek.averages[0]?.average.kcal).toBe(200);
    expect(fullWeek.averages[0]?.average.protein_g).toBe(15);

    const cutWeek = history.read(
      getLogInputSchema.parse({
        from: '2026-12-30',
        to: '2027-01-02',
        view: 'week',
      }),
    );
    expect(cutWeek.averages).toHaveLength(1);
    expect(cutWeek.averages[0]).toMatchObject({
      from: '2026-12-30',
      to: '2027-01-02',
      days_with_food: 2,
      days_with_water: 1,
    });
    expect(cutWeek.averages[0]?.average.kcal).toBe(300);
  });

  it('returns no averages for ranges with no food or water', () => {
    const {history} = seedAverages();
    const result = history.read(
      getLogInputSchema.parse({
        from: '2026-11-01',
        to: '2026-11-30',
        view: 'week',
      }),
    );
    expect(result.averages).toEqual([]);
    expect(result.days).toEqual([]);
    expect(result.entries).toEqual([]);
    expect(result.water).toEqual([]);
    expect(result.next_cursor).toBeNull();
  });

  it('cuts month averages at a year border and leaves days empty', () => {
    const {history} = seedAverages();
    const result = history.read(
      getLogInputSchema.parse({
        from: '2026-12-30',
        to: '2027-01-02',
        view: 'month',
      }),
    );
    expect(result.entries).toEqual([]);
    expect(result.water).toEqual([]);
    expect(result.days).toEqual([]);
    expect(result.averages).toHaveLength(2);
    expect(result.averages[0]).toMatchObject({
      from: '2026-12-30',
      to: '2026-12-31',
      days_with_food: 1,
      days_with_water: 1,
    });
    expect(result.averages[0]?.average.kcal).toBeNull();
    expect(result.averages[0]?.water_ml).toBe(500);
    expect(result.averages[1]).toMatchObject({
      from: '2027-01-01',
      to: '2027-01-02',
      days_with_food: 1,
      days_with_water: 0,
      water_ml: null,
    });
    expect(result.averages[1]?.average.kcal).toBe(300);
  });
});

describe('SqliteHistoryService day status', () => {
  /** Today is 2026-12-27. */
  function seedStatuses(): ReturnType<typeof setup> {
    const setupResult = setup();
    const {db, clock, foodLog} = setupResult;
    const days = new SqliteDayStatusService({
      db,
      clock,
      rules: new ClockDayRules(clock, 'Asia/Kolkata'),
    });
    foodLog.add([
      food('A', '2026-12-21', {
        nutrients: nutrients({kcal: 900, micros: {iron_mg: 8}}),
      }),
      food('B', '2026-12-24', {nutrients: nutrients({kcal: 5000})}),
      food('C', '2026-12-27', {nutrients: nutrients({kcal: 700})}),
    ]);
    addWater(db, '2026-12-24', 3000);
    addWater(db, '2026-12-27', 100);
    days.set('2026-12-22', 'fast');
    days.set('2026-12-23', 'incomplete');
    days.set('2026-12-24', 'incomplete');
    return setupResult;
  }

  const WEEK = {from: '2026-12-21', to: '2026-12-27'};

  it('counts a fast day with 0 and leaves out today and incomplete days', () => {
    const {history} = seedStatuses();
    const [week] = history.read(
      getLogInputSchema.parse({...WEEK, view: 'week'}),
    ).averages;
    // Days 21 and 22: (900 + 0) / 2 kcal and (8 + 0) / 2 mg of iron.
    expect(week?.average.kcal).toBe(450);
    expect(week?.average.micros).toEqual({iron_mg: 4});
    expect(week?.days_used).toMatchObject({kcal: 2, iron_mg: 2});
    // A fast day has no food.
    expect(week?.days_with_food).toBe(1);
    expect(week?.water_ml).toBeNull();
    expect(week?.days_with_water).toBe(0);
    expect(week?.incomplete).not.toContainEqual(
      expect.objectContaining({nutrient: 'kcal'}),
    );
    expect(week?.incomplete).toContainEqual({
      nutrient: 'protein_g',
      days: ['2026-12-21'],
    });
    expect(week?.incomplete.map(part => part.nutrient)).not.toContain(
      'iron_mg',
    );
  });

  it('takes micronutrient keys only from the days that count', () => {
    const {foodLog, history} = seedStatuses();
    foodLog.add([
      food('Today', '2026-12-27', {
        nutrients: nutrients({micros: {zinc_mg: 5}}),
      }),
      food('D', '2026-12-25', {
        nutrients: nutrients({kcal: 100}),
      }),
      food('E', '2026-12-25', {
        nutrients: nutrients({kcal: 900, micros: {copper_mg: 1}}),
      }),
      food('F', '2026-12-26', {
        nutrients: nutrients({kcal: 500, micros: {zinc_mg: 5}}),
      }),
      food('G', '2026-12-26', {
        nutrients: nutrients({kcal: 500}),
      }),
    ]);
    const [week] = history.read(
      getLogInputSchema.parse({...WEEK, view: 'week'}),
    ).averages;
    // Copper: day 25 has 90% of the kcal, and the fast day has 0.
    // Days 21 and 26 have no value, so they do not count.
    expect(week?.average.micros['copper_mg']).toBe(0.5);
    expect(week?.days_used['copper_mg']).toBe(2);
    // Zinc: day 26 has only 50% of the kcal. The fast day is left.
    expect(week?.average.micros['zinc_mg']).toBe(0);
    expect(week?.days_used['zinc_mg']).toBe(1);
  });

  it('gives a period with only a status', () => {
    const {history} = seedStatuses();
    const read = (from: string) =>
      history.read(getLogInputSchema.parse({from, view: 'week'})).averages;

    expect(read('2026-12-22')[0]).toMatchObject({
      days_with_food: 0,
      average: {kcal: 0, sodium_mg: 0},
    });
    expect(read('2026-12-23')[0]).toMatchObject({
      days_with_food: 0,
      average: {kcal: null},
    });
  });

  it('keeps the totals of each day in the view day', () => {
    const {history} = seedStatuses();
    const result = history.read(
      getLogInputSchema.parse({...WEEK, view: 'day'}),
    );
    expect(
      result.days.map(day => [
        day.food_day,
        day.status,
        day.total.nutrients.kcal,
      ]),
    ).toEqual([
      ['2026-12-21', null, 900],
      ['2026-12-22', 'fast', null],
      ['2026-12-23', 'incomplete', null],
      ['2026-12-24', 'incomplete', 5000],
      ['2026-12-27', null, 700],
    ]);
    expect(result.averages.map(day => day.average.kcal)).toEqual([
      900,
      null,
      null,
      5000,
      700,
    ]);
  });

  it('shows days with only a status, but not with a filter or a cursor', () => {
    const {history} = seedStatuses();
    const read = (changes: object) =>
      history.read(getLogInputSchema.parse({...WEEK, ...changes}));
    const daysOf = (changes: object) =>
      read(changes).days.map(day => [day.food_day, day.status]);

    expect(daysOf({})).toEqual([
      ['2026-12-21', null],
      ['2026-12-22', 'fast'],
      ['2026-12-23', 'incomplete'],
      ['2026-12-24', 'incomplete'],
      ['2026-12-27', null],
    ]);
    expect(daysOf({meal: 'lunch'}).map(([day]) => day)).toEqual([
      '2026-12-21',
      '2026-12-24',
      '2026-12-27',
    ]);
    const cursor = read({limit: 1}).next_cursor;
    expect(daysOf({limit: 1, cursor}).map(([day]) => day)).toEqual([
      '2026-12-24',
    ]);
  });
});
