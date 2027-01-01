import {describe, expect, it} from 'vitest';
import {fixtureCatalog} from '../../../tests/fixtures/catalog.ts';
import {
  FixedClock,
  memoryMain,
  memoryRestaurants,
} from '../../../tests/fixtures/core.ts';
import {
  copyEntriesInputSchema,
  logFoodInputSchema,
  logWaterInputSchema,
} from '../../schemas/log.ts';
import {DEFAULT_SETTINGS} from '../contracts/platform.ts';
import {DEFAULT_USER_SETTINGS} from '../contracts/settings.ts';
import {createCrumb} from './create_crumb.ts';
import {crumbError, errorCode, setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';
const PAST = '2026-12-26';
const NEXT = '2026-12-28';

type FlowApp = ReturnType<typeof setupFlow>['app'];

function setupInTimezone(now: string, timezone: string) {
  const main = memoryMain();
  const restaurants = memoryRestaurants();
  const clock = new FixedClock(now);
  const app = createCrumb({
    main,
    restaurants,
    catalog: fixtureCatalog(),
    settings: {...DEFAULT_SETTINGS, timezone},
    clock,
  });
  return {app, main, clock};
}

function addWater(
  app: FlowApp,
  amount = 1,
  unit: 'ml' | 'l' | 'glass' | 'bottle' = 'glass',
  foodDay = DAY,
  repeatKey?: string,
  eatenAt?: string,
): ReturnType<FlowApp['logWater']> {
  return app.logWater(
    logWaterInputSchema.parse({
      amount,
      unit,
      food_day: foodDay,
      ...(repeatKey === undefined ? {} : {repeat_key: repeatKey}),
      ...(eatenAt === undefined ? {} : {eaten_at: eatenAt}),
    }),
  );
}

function logFood(
  app: FlowApp,
  foodKey: string,
  meal: 'breakfast' | 'lunch' | 'snack' | 'dinner',
  foodDay = DAY,
  eatenAt?: string,
): ReturnType<FlowApp['logFood']> {
  return app.logFood(
    logFoodInputSchema.parse({
      items: [{food_key: foodKey, amount: 1, unit: 'katori'}],
      food_day: foodDay,
      meal,
      ...(eatenAt === undefined ? {} : {eaten_at: eatenAt}),
    }),
  );
}

function copy(
  app: FlowApp,
  data: Record<string, unknown>,
): ReturnType<FlowApp['copyEntries']> {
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
      eaten_at: '2026-12-28T12:00:00+05:30',
      time_assumed: true,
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
  it('copies a food entry to another day with the usual time and kept values', () => {
    const {app} = setupFlow();
    const source = logFood(app, 'demo:2', 'lunch').entries[0];
    const result = copy(app, {
      entry_id: source?.id,
      to_day: '2026-12-29',
    });
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      food_day: '2026-12-29',
      eaten_at: '2026-12-29T13:30:00+05:30',
      time_assumed: true,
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
      eaten_at: '2026-12-29T12:00:00+05:30',
      time_assumed: true,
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
  it('copies a full day and keeps each clock time on the new day for food and water', () => {
    const {app} = setupFlow();
    logFood(app, 'demo:1', 'breakfast', PAST, '2026-12-26T08:00:00+05:30');
    logFood(app, 'demo:2', 'lunch', PAST, '2026-12-26T12:00:00+05:30');
    addWater(app, 2, 'glass', PAST, undefined, '2026-12-26T09:00:00+05:30');
    const result = copy(app, {
      from_day: PAST,
      to_day: DAY,
      include_water: true,
    });
    expect(result.entries).toHaveLength(2);
    expect(result.entries.map(entry => entry.eaten_at)).toEqual([
      '2026-12-27T08:00:00+05:30',
      '2026-12-27T12:00:00+05:30',
    ]);
    expect(result.water).toHaveLength(1);
    expect(result.water[0]?.eaten_at).toBe('2026-12-27T09:00:00+05:30');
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
    expect(result.entries[0]).toMatchObject({
      eaten_at: '2026-12-28T08:00:00+05:30',
      time_assumed: true,
    });
    expect(result.water).toEqual([]);
  });

  it('copies one meal to today with the present time as before', () => {
    const {app} = setupFlow();
    logFood(app, 'demo:1', 'breakfast', PAST, '2026-12-26T08:00:00+05:30');
    logFood(app, 'demo:2', 'lunch', PAST, '2026-12-26T12:00:00+05:30');
    const result = copy(app, {from_day: PAST, from_meal: 'breakfast'});
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      food_day: DAY,
      eaten_at: '2026-12-27T13:05:00+05:30',
    });
  });

  it('copies a full day to today at noon and makes later times now', () => {
    const {app} = setupFlow('2026-12-27T12:00:00+05:30');
    logFood(app, 'demo:1', 'breakfast', PAST, '2026-12-26T08:00:00+05:30');
    logFood(app, 'demo:2', 'lunch', PAST, '2026-12-26T12:00:00+05:30');
    logFood(app, 'demo:3', 'dinner', PAST, '2026-12-26T19:00:00+05:30');
    addWater(app, 1, 'glass', PAST, undefined, '2026-12-26T20:00:00+05:30');
    const result = copy(app, {from_day: PAST, include_water: true});
    expect(result.entries.map(entry => entry.eaten_at)).toEqual([
      '2026-12-27T08:00:00+05:30',
      '2026-12-27T12:00:00+05:30',
      '2026-12-27T12:00:00+05:30',
    ]);
    expect(result.water[0]?.eaten_at).toBe('2026-12-27T12:00:00+05:30');
    expect(result.entries.every(entry => !entry.time_assumed)).toBe(true);
    expect(result.day.food_day).toBe(DAY);
  });

  it('copies a full day to a past day without an assumed error', () => {
    const {app} = setupFlow();
    logFood(app, 'demo:1', 'breakfast', DAY, '2026-12-27T08:00:00+05:30');
    logFood(app, 'demo:2', 'dinner', DAY, '2026-12-27T19:00:00+05:30');
    addWater(app, 1, 'bottle', DAY, undefined, '2026-12-27T20:00:00+05:30');
    const result = copy(app, {
      from_day: DAY,
      to_day: PAST,
      include_water: true,
    });
    expect(result.entries.map(entry => entry.eaten_at)).toEqual([
      '2026-12-26T08:00:00+05:30',
      '2026-12-26T19:00:00+05:30',
    ]);
    expect(result.water[0]?.eaten_at).toBe('2026-12-26T20:00:00+05:30');
    expect(result.day.food_day).toBe(PAST);
  });

  it('copies a full day to a future day and keeps each clock time', () => {
    const {app} = setupFlow();
    logFood(app, 'demo:1', 'breakfast', PAST, '2026-12-26T08:00:00+05:30');
    logFood(app, 'demo:2', 'lunch', PAST);
    addWater(app, 1, 'glass', PAST, undefined, '2026-12-26T09:00:00+05:30');
    addWater(app, 1, 'glass', PAST);
    const result = copy(app, {
      from_day: PAST,
      to_day: NEXT,
      include_water: true,
    });
    expect(result.entries).toHaveLength(2);
    // The entries without a sent time have the usual time and the mark.
    expect(
      result.entries.map(entry => [entry.eaten_at, entry.time_assumed]),
    ).toEqual([
      ['2026-12-28T08:00:00+05:30', false],
      ['2026-12-28T13:30:00+05:30', true],
    ]);
    expect(
      result.water.map(entry => [entry.eaten_at, entry.time_assumed]),
    ).toEqual([
      ['2026-12-28T09:00:00+05:30', false],
      ['2026-12-28T12:00:00+05:30', true],
    ]);
  });

  it('keeps an explicit eaten_at for each food and moves the water', () => {
    const {app} = setupFlow();
    logFood(app, 'demo:1', 'breakfast', PAST, '2026-12-26T08:00:00+05:30');
    logFood(app, 'demo:2', 'lunch', PAST, '2026-12-26T12:00:00+05:30');
    addWater(app, 1, 'glass', PAST, undefined, '2026-12-26T09:00:00+05:30');
    addWater(app, 1, 'glass', PAST, undefined, '2026-12-26T20:00:00+05:30');
    const explicit = '2026-12-27T10:00:00+05:30';
    const result = copy(app, {
      from_day: PAST,
      to_day: DAY,
      eaten_at: explicit,
      include_water: true,
    });
    expect(result.entries).toHaveLength(2);
    expect(result.entries.every(entry => entry.eaten_at === explicit)).toBe(
      true,
    );
    expect(result.water.map(entry => entry.eaten_at)).toEqual([
      '2026-12-27T09:00:00+05:30',
      '2026-12-27T13:05:00+05:30',
    ]);
  });

  it('keeps the local time of an input with another offset', () => {
    const {app} = setupFlow();
    logFood(app, 'demo:1', 'breakfast', PAST, '2026-12-26T06:00:00Z');
    addWater(app, 1, 'glass', PAST, undefined, '2026-12-26T05:00:00Z');
    const result = copy(app, {
      from_day: PAST,
      to_day: DAY,
      include_water: true,
    });
    expect(result.entries[0]?.eaten_at).toBe('2026-12-27T11:30:00+05:30');
    expect(result.water[0]?.eaten_at).toBe('2026-12-27T10:30:00+05:30');
  });

  it('uses the rules timezone when it moves a time', () => {
    const {app} = setupInTimezone('2026-12-27T12:00:00Z', 'Europe/Berlin');
    logFood(app, 'demo:1', 'breakfast', PAST, '2026-12-26T11:00:00+05:30');
    const result = copy(app, {from_day: PAST, to_day: DAY});
    expect(result.entries[0]?.eaten_at).toBe('2026-12-27T06:30:00+01:00');
  });

  it('moves a time after midnight with a day start of 04:00', () => {
    const {app, main, clock} = setupFlow('2026-12-29T13:05:00+05:30');
    main
      .prepare(
        'INSERT INTO settings (id, meal_times_json, day_start, updated_at) VALUES (1, ?, ?, ?)',
      )
      .run(
        JSON.stringify(DEFAULT_USER_SETTINGS.meal_times),
        '04:00',
        clock.now().toISOString(),
      );
    expect(app.getSettings().day_start).toBe('04:00');
    logFood(
      app,
      'demo:1',
      'breakfast',
      '2026-12-27',
      '2026-12-28T01:30:00+05:30',
    );
    addWater(
      app,
      1,
      'glass',
      '2026-12-27',
      undefined,
      '2026-12-28T01:30:00+05:30',
    );
    const result = copy(app, {
      from_day: '2026-12-27',
      to_day: '2026-12-28',
      include_water: true,
    });
    expect(result.entries[0]?.eaten_at).toBe('2026-12-29T01:30:00+05:30');
    expect(result.water[0]?.eaten_at).toBe('2026-12-29T01:30:00+05:30');
  });

  it('keeps logged_from and replaces log_group in a full day copy', () => {
    const {app, main} = setupFlow();
    const first = logFood(
      app,
      'demo:1',
      'breakfast',
      PAST,
      '2026-12-26T08:00:00+05:30',
    ).entries[0];
    const second = logFood(
      app,
      'demo:2',
      'lunch',
      PAST,
      '2026-12-26T12:00:00+05:30',
    ).entries[0];
    logFood(app, 'demo:3', 'dinner', PAST, '2026-12-26T19:00:00+05:30');
    main
      .prepare(
        'UPDATE log_entries SET logged_from = ?, log_group = ? WHERE id IN (?, ?)',
      )
      .run('meal:testmeal01', 'groupA', first?.id ?? '', second?.id ?? '');
    const result = copy(app, {from_day: PAST, to_day: DAY});
    const rowOf = (id: string) =>
      main
        .prepare('SELECT logged_from, log_group FROM log_entries WHERE id = ?')
        .get(id) as {logged_from: string | null; log_group: string | null};
    const byFood = new Map(
      result.entries.map(entry => [entry.food_key, rowOf(entry.id)]),
    );
    const groupOne = byFood.get('demo:1');
    const groupTwo = byFood.get('demo:2');
    const groupThree = byFood.get('demo:3');
    expect(groupOne?.logged_from).toBe('meal:testmeal01');
    expect(groupTwo?.logged_from).toBe('meal:testmeal01');
    expect(groupOne?.log_group).not.toBeNull();
    expect(groupOne?.log_group).not.toBe('groupA');
    expect(groupTwo?.log_group).toBe(groupOne?.log_group);
    expect(groupThree?.logged_from).toBeNull();
    expect(groupThree?.log_group).not.toBeNull();
    expect(groupThree?.log_group).not.toBe(groupOne?.log_group);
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
