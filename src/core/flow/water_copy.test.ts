import {describe, expect, it} from 'vitest';
import {copyEntriesInputSchema} from '../../schemas/log.ts';
import {logFoodInputSchema, logWaterInputSchema} from '../../schemas/log.ts';
import {crumbError, errorCode, setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';
const NEXT = '2026-12-28';

function addWater(
  app: ReturnType<typeof setupFlow>['app'],
  amount = 1,
  unit: 'ml' | 'l' | 'glass' | 'bottle' = 'glass',
  foodDay = DAY,
  repeatKey?: string,
): ReturnType<typeof app.logWater> {
  return app.logWater(
    logWaterInputSchema.parse({
      amount,
      unit,
      food_day: foodDay,
      ...(repeatKey === undefined ? {} : {repeat_key: repeatKey}),
    }),
  );
}

function logFood(
  app: ReturnType<typeof setupFlow>['app'],
  foodKey: string,
  meal: 'breakfast' | 'lunch' | 'dinner',
  foodDay = DAY,
): ReturnType<typeof app.logFood> {
  return app.logFood(
    logFoodInputSchema.parse({
      items: [{food_key: foodKey, amount: 1, unit: 'katori'}],
      food_day: foodDay,
      meal,
    }),
  );
}

function copy(
  app: ReturnType<typeof setupFlow>['app'],
  data: Record<string, unknown>,
): ReturnType<typeof app.copyEntries> {
  return app.copyEntries(copyEntriesInputSchema.parse(data));
}

describe('logWater', () => {
  it('uses DayRules, converts units and returns day totals', () => {
    const {app} = setupFlow();
    const result = addWater(app, 2, 'glass');
    expect(result.entry).toMatchObject({
      food_day: DAY,
      eaten_at: '2026-12-27T13:05:00+05:30',
      ml: 500,
      exact_words: null,
    });
    expect(result.assumed).toEqual(['eaten_at']);
    expect(result.day.food_day).toBe(DAY);
    expect(result.day.water_ml).toBe(500);
    expect(addWater(app, 1, 'bottle').day.water_ml).toBe(1500);
    expect(addWater(app, 2, 'l', NEXT).entry).toMatchObject({
      food_day: NEXT,
      eaten_at: null,
      ml: 2000,
    });
  });

  it('stores the day totals at the time of a repeated water call', () => {
    const {app, main} = setupFlow();
    const request = logWaterInputSchema.parse({
      amount: 1,
      unit: 'glass',
      food_day: DAY,
      repeat_key: 'water-once',
    });
    const first = app.logWater(request);
    expect(first.day.water_ml).toBe(250);
    app.logWater(
      logWaterInputSchema.parse({amount: 1, unit: 'bottle', food_day: DAY}),
    );
    const repeated = app.logWater(request);
    expect(repeated).toEqual(first);
    expect(repeated.day.water_ml).toBe(250);
    expect(
      main.prepare('SELECT count(*) FROM water_entries').pluck().get(),
    ).toBe(2);
    const conflict = crumbError(() => app.logWater({...request, amount: 2}));
    expect(conflict?.code).toBe('repeat_conflict');
  });
});

describe('copyEntries for single entries', () => {
  it('copies a food entry to another day with blank time and kept values', () => {
    const {app} = setupFlow();
    const source = logFood(app, 'demo:2', 'lunch').entries[0];
    const result = copy(app, {
      entry_id: source?.id,
      to_day: '2026-12-29',
    });
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      food_day: '2026-12-29',
      eaten_at: null,
      meal: 'lunch',
      name: 'Dal Tadka',
      amount: 1,
      unit: 'katori',
      grams: 150,
      food_key: 'demo:2',
      source: 'catalog',
    });
    expect(result.entries[0]?.id).not.toBe(source?.id);
    expect(result.entries[0]?.nutrients.kcal).toBe(195);
    expect(result.water).toEqual([]);
    expect(result.day.food_day).toBe('2026-12-29');
    expect(result.day.entry_count).toBe(1);
  });

  it('defaults to today, uses now as the time and gives the duplicate note', () => {
    const {app} = setupFlow();
    const source = logFood(app, 'demo:2', 'lunch').entries[0];
    const result = copy(app, {entry_id: source?.id});
    expect(result.entries[0]).toMatchObject({
      food_day: DAY,
      eaten_at: '2026-12-27T13:05:00+05:30',
      meal: 'lunch',
    });
    expect(result.notes).toContain(`Possible duplicate of ${source?.id ?? ''}`);
  });

  it('does not add a duplicate note when the meal changes and takes a sent time', () => {
    const {app} = setupFlow();
    const source = logFood(app, 'demo:2', 'lunch').entries[0];
    const result = copy(app, {
      entry_id: source?.id,
      to_meal: 'dinner',
      eaten_at: '2026-12-27T20:00:00+05:30',
    });
    expect(result.notes).toEqual([]);
    expect(result.entries[0]?.meal).toBe('dinner');
    expect(result.entries[0]?.eaten_at).toBe('2026-12-27T20:00:00+05:30');
  });

  it('copies one water entry, with or without include_water', () => {
    const {app} = setupFlow();
    const water = addWater(app, 1, 'glass').entry;
    const copied = copy(app, {
      entry_id: water.id,
      to_day: '2026-12-29',
      include_water: true,
    });
    expect(copied.entries).toEqual([]);
    expect(copied.water[0]).toMatchObject({
      food_day: '2026-12-29',
      eaten_at: null,
      ml: 250,
    });
    expect(copied.day.water_ml).toBe(250);

    const without = copy(app, {
      entry_id: water.id,
      to_day: '2026-12-30',
    });
    expect(without.water).toHaveLength(1);
    expect(without.day.water_ml).toBe(250);
  });
});

describe('copyEntries for a meal or whole day', () => {
  it('copies a whole day and its water, with blank time on another day', () => {
    const {app} = setupFlow();
    logFood(app, 'demo:1', 'breakfast');
    logFood(app, 'demo:2', 'lunch');
    addWater(app, 2, 'glass');
    const result = copy(app, {
      from_day: DAY,
      to_day: NEXT,
      include_water: true,
    });
    expect(result.entries).toHaveLength(2);
    expect(result.entries.map(entry => entry.meal)).toEqual([
      'breakfast',
      'lunch',
    ]);
    expect(result.entries.every(entry => entry.eaten_at === null)).toBe(true);
    expect(result.water).toHaveLength(1);
    expect(result.water[0]).toMatchObject({food_day: NEXT, ml: 500});
    expect(result.day.entry_count).toBe(2);
    expect(result.day.water_ml).toBe(500);
  });

  it('copies only one meal and does not copy water for a meal', () => {
    const {app} = setupFlow();
    logFood(app, 'demo:1', 'breakfast');
    logFood(app, 'demo:2', 'lunch');
    addWater(app, 1, 'glass');
    const result = copy(app, {
      from_day: DAY,
      from_meal: 'breakfast',
      to_day: NEXT,
      include_water: true,
    });
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]?.name).toBe('Dal');
    expect(result.water).toEqual([]);
  });

  it('uses now when a whole day is copied to today without a time', () => {
    const {app} = setupFlow();
    logFood(app, 'demo:2', 'lunch', '2026-12-26');
    const result = copy(app, {from_day: '2026-12-26'});
    expect(result.entries[0]).toMatchObject({
      food_day: DAY,
      eaten_at: '2026-12-27T13:05:00+05:30',
    });
  });

  it('does not copy water for a whole day unless include_water is set', () => {
    const {app} = setupFlow();
    logFood(app, 'demo:2', 'lunch');
    addWater(app, 1, 'bottle');
    const result = copy(app, {from_day: DAY, to_day: NEXT});
    expect(result.water).toEqual([]);
    expect(result.day.water_ml).toBeNull();
  });

  it('gives duplicate notes when copied onto the same day and meal', () => {
    const {app} = setupFlow();
    const first = logFood(app, 'demo:1', 'breakfast').entries[0];
    const second = logFood(app, 'demo:2', 'lunch').entries[0];
    const result = copy(app, {from_day: DAY, to_day: DAY});
    expect(result.entries).toHaveLength(2);
    expect(result.notes).toContain(`Possible duplicate of ${first?.id ?? ''}`);
    expect(result.notes).toContain(`Possible duplicate of ${second?.id ?? ''}`);
  });

  it('copies water-only days when include_water is set', () => {
    const {app} = setupFlow();
    addWater(app, 1, 'bottle');
    const result = copy(app, {
      from_day: DAY,
      to_day: NEXT,
      include_water: true,
    });
    expect(result.entries).toEqual([]);
    expect(result.water).toHaveLength(1);
    expect(result.day.water_ml).toBe(1000);
  });
});

describe('copyEntries repeat keys and errors', () => {
  it('stores the day totals of a repeated copy', () => {
    const {app, main} = setupFlow();
    logFood(app, 'demo:2', 'lunch');
    const request = copyEntriesInputSchema.parse({
      from_day: DAY,
      to_day: NEXT,
      include_water: true,
      repeat_key: 'copy-once',
    });
    const first = app.copyEntries(request);
    expect(first.day.entry_count).toBe(1);
    logFood(app, 'demo:1', 'dinner', NEXT);
    const again = app.copyEntries(request);
    expect(again).toEqual(first);
    expect(again.day.entry_count).toBe(1);
    expect(main.prepare('SELECT count(*) FROM log_entries').pluck().get()).toBe(
      3,
    );
    expect(
      crumbError(() => app.copyEntries({...request, to_day: '2026-12-30'}))
        ?.code,
    ).toBe('repeat_conflict');
  });

  it('reports missing sources and deleted entries', () => {
    const {app} = setupFlow();
    expect(errorCode(() => copy(app, {from_day: DAY}))).toBe('not_found');
    expect(errorCode(() => copy(app, {entry_id: 'entry:missing00'}))).toBe(
      'not_found',
    );
    const source = logFood(app, 'demo:1', 'lunch').entries[0];
    app.deleteItem({id: source?.id ?? ''});
    expect(errorCode(() => copy(app, {entry_id: source?.id}))).toBe('deleted');
  });
});
