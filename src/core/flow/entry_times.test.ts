import {describe, expect, it} from 'vitest';
import {importLogInputSchema} from '../../schemas/import_log.ts';
import {
  copyEntriesInputSchema,
  getLogInputSchema,
  logFoodInputSchema,
  logWaterInputSchema,
  updateEntryInputSchema,
} from '../../schemas/log.ts';
import type {LogEntry, WaterEntry} from '../../schemas/log.ts';
import {saveSettingsInputSchema} from '../../schemas/settings.ts';
import {errorCode, setupFlow} from './test_helpers.ts';

// The fixed clock is 2026-12-27 13:05 in India.
const DAY = '2026-12-27';
const PAST = '2026-12-26';
const OLDER = '2026-12-20';
const LATER = '2026-12-29';
const NOW = '2026-12-27T13:05:00+05:30';

type FlowApp = ReturnType<typeof setupFlow>['app'];

function logFood(app: FlowApp, when: Record<string, unknown>): LogEntry {
  const result = app.logFood(
    logFoodInputSchema.parse({
      items: [{food_key: 'demo:2', amount: 1, unit: 'katori'}],
      ...when,
    }),
  );
  const [entry] = result.entries;
  if (entry === undefined) throw new Error('expected an entry');
  return entry;
}

function logWater(app: FlowApp, when: Record<string, unknown>): WaterEntry {
  return app.logWater(
    logWaterInputSchema.parse({amount: 1, unit: 'glass', ...when}),
  ).entry;
}

function copy(app: FlowApp, input: Record<string, unknown>) {
  return app.copyEntries(copyEntriesInputSchema.parse(input));
}

function update(app: FlowApp, input: Record<string, unknown>) {
  return app.updateEntry(updateEntryInputSchema.parse(input));
}

function times(
  entries: readonly {eaten_at: string | null; time_assumed: boolean}[],
): [string | null, boolean][] {
  return entries.map(entry => [entry.eaten_at, entry.time_assumed]);
}

describe('the time of a new entry', () => {
  it('is the sent time, then now for today, then the usual time', () => {
    const {app} = setupFlow();
    const sent = `${OLDER}T19:45:00+05:30`;
    expect(
      times([
        logFood(app, {eaten_at: sent}),
        logFood(app, {food_day: DAY, meal: 'dinner'}),
        logFood(app, {food_day: OLDER, meal: 'dinner'}),
        logFood(app, {food_day: LATER, meal: 'snack'}),
        logWater(app, {}),
        logWater(app, {food_day: OLDER}),
      ]),
    ).toEqual([
      [sent, false],
      [NOW, false],
      [`${OLDER}T21:30:00+05:30`, true],
      [`${LATER}T17:30:00+05:30`, true],
      [NOW, false],
      [`${OLDER}T12:00:00+05:30`, true],
    ]);
  });

  it('puts eaten_at in assumed and still asks for a meal', () => {
    const {app} = setupFlow();
    const food = app.logFood(
      logFoodInputSchema.parse({
        food_day: OLDER,
        meal: 'lunch',
        items: [{food_key: 'demo:2', amount: 1, unit: 'katori'}],
      }),
    );
    expect(food.assumed).toEqual(['eaten_at']);
    expect(food.item_assumed).toEqual([{index: 0, assumed: ['eaten_at']}]);
    const water = app.logWater(
      logWaterInputSchema.parse({amount: 1, unit: 'glass', food_day: OLDER}),
    );
    expect(water.assumed).toEqual(['eaten_at']);
    expect(errorCode(() => logFood(app, {food_day: OLDER}))).toBe(
      'meal_required',
    );
  });

  it('follows a changed meal_times and a day start of 04:00', () => {
    const {app} = setupFlow();
    app.saveSettings(
      saveSettingsInputSchema.parse({
        day_start: '04:00',
        meal_times: [
          {time: '08:00', meal: 'breakfast'},
          {time: '22:00', meal: 'dinner'},
        ],
      }),
    );
    expect(logFood(app, {food_day: OLDER, meal: 'dinner'}).eaten_at).toBe(
      '2026-12-21T01:00:00+05:30',
    );
  });

  it('refuses a null time in the log calls', () => {
    for (const schema of [logFoodInputSchema, logWaterInputSchema]) {
      const result = schema.safeParse({
        items: [{food_key: 'demo:2'}],
        amount: 1,
        unit: 'glass',
        eaten_at: null,
      });
      expect(result.error?.issues.map(issue => issue.path[0])).toContain(
        'eaten_at',
      );
    }
  });

  it('shows no first and last time for a meal with only a usual time', () => {
    const {app} = setupFlow();
    logFood(app, {food_day: OLDER, meal: 'dinner'});
    const mealsOf = () =>
      app.getLog(getLogInputSchema.parse({from: OLDER})).days[0]?.meals;
    expect(mealsOf()).toMatchObject([
      {meal: 'dinner', first_eaten_at: null, last_eaten_at: null},
    ]);
    const known = `${OLDER}T20:00:00+05:30`;
    logFood(app, {food_day: OLDER, meal: 'dinner', eaten_at: known});
    expect(mealsOf()).toMatchObject([
      {entry_count: 2, first_eaten_at: known, last_eaten_at: known},
    ]);
  });

  it('gives imported entries the usual time, also on today', () => {
    const {app, main} = setupFlow();
    app.importLog(
      importLogInputSchema.parse({
        entries: [
          {
            client_id: 'a',
            food_key: 'demo:2',
            amount: 1,
            unit: 'katori',
            food_day: OLDER,
            meal: 'breakfast',
          },
          {
            client_id: 'b',
            food_key: 'demo:2',
            amount: 1,
            unit: 'katori',
            food_day: DAY,
            meal: 'breakfast',
          },
          {client_id: 'c', water: {amount: 1, unit: 'glass'}, food_day: OLDER},
          {
            client_id: 'd',
            water: {amount: 1, unit: 'glass'},
            eaten_at: `${OLDER}T07:00:00+05:30`,
          },
        ],
      }),
    );
    const food = main
      .prepare('SELECT eaten_at, time_assumed FROM log_entries ORDER BY rowid')
      .raw()
      .all();
    expect(food).toEqual([
      [`${OLDER}T08:00:00+05:30`, 1],
      [`${DAY}T08:00:00+05:30`, 1],
    ]);
    const water = main
      .prepare(
        'SELECT eaten_at, time_assumed FROM water_entries ORDER BY rowid',
      )
      .raw()
      .all();
    expect(water).toEqual([
      [`${OLDER}T12:00:00+05:30`, 1],
      [`${OLDER}T07:00:00+05:30`, 0],
    ]);
  });
});

describe('the time of a copy', () => {
  function sources(app: FlowApp) {
    const exact = logFood(app, {
      eaten_at: `${PAST}T08:10:00+05:30`,
      meal: 'breakfast',
    });
    const guess = logFood(app, {food_day: PAST, meal: 'dinner'});
    const exactWater = logWater(app, {eaten_at: `${PAST}T20:00:00+05:30`});
    const guessWater = logWater(app, {food_day: PAST});
    return {exact, guess, exactWater, guessWater};
  }

  it('gives one entry the usual time of the new day and meal', () => {
    const {app} = setupFlow();
    const {exact, guess, guessWater} = sources(app);
    expect(
      times(copy(app, {entry_id: exact.id, to_day: OLDER}).entries),
    ).toEqual([[`${OLDER}T08:00:00+05:30`, true]]);
    expect(
      times(
        copy(app, {entry_id: guess.id, to_day: LATER, to_meal: 'lunch'})
          .entries,
      ),
    ).toEqual([[`${LATER}T13:30:00+05:30`, true]]);
    expect(
      times(copy(app, {entry_id: guessWater.id, to_day: OLDER}).water),
    ).toEqual([[`${OLDER}T12:00:00+05:30`, true]]);
  });

  it('logs one entry or one meal now for today, without the mark', () => {
    const {app} = setupFlow();
    const {guess, guessWater} = sources(app);
    expect(times(copy(app, {entry_id: guess.id}).entries)).toEqual([
      [NOW, false],
    ]);
    expect(times(copy(app, {entry_id: guessWater.id}).water)).toEqual([
      [NOW, false],
    ]);
    expect(
      times(copy(app, {from_day: PAST, from_meal: 'dinner'}).entries),
    ).toEqual([[NOW, false]]);
  });

  it('gives a meal on a different day the usual time', () => {
    const {app} = setupFlow();
    sources(app);
    expect(
      times(
        copy(app, {from_day: PAST, from_meal: 'breakfast', to_day: OLDER})
          .entries,
      ),
    ).toEqual([[`${OLDER}T08:00:00+05:30`, true]]);
  });

  it('keeps exact clock times and calculates usual times for a full day', () => {
    const {app} = setupFlow();
    sources(app);
    const older = copy(app, {
      from_day: PAST,
      to_day: OLDER,
      include_water: true,
    });
    expect(times(older.entries)).toEqual([
      [`${OLDER}T08:10:00+05:30`, false],
      [`${OLDER}T21:30:00+05:30`, true],
    ]);
    expect(times(older.water)).toEqual([
      [`${OLDER}T12:00:00+05:30`, true],
      [`${OLDER}T20:00:00+05:30`, false],
    ]);
    // Today: 21:30 and 20:00 are later than now.
    const today = copy(app, {from_day: PAST, include_water: true});
    expect(times(today.entries)).toEqual([
      [`${DAY}T08:10:00+05:30`, false],
      [NOW, true],
    ]);
    expect(times(today.water)).toEqual([
      [`${DAY}T12:00:00+05:30`, true],
      [NOW, false],
    ]);
  });

  it('uses to_meal for a usual time of a full day', () => {
    const {app} = setupFlow();
    sources(app);
    expect(
      times(
        copy(app, {from_day: PAST, to_day: OLDER, to_meal: 'snack'}).entries,
      ),
    ).toEqual([
      [`${OLDER}T08:10:00+05:30`, false],
      [`${OLDER}T17:30:00+05:30`, true],
    ]);
  });

  it('takes a sent time without the mark, and moves the water', () => {
    const {app} = setupFlow();
    const {guess, guessWater} = sources(app);
    const sent = `${OLDER}T09:00:00+05:30`;
    expect(
      times(
        copy(app, {entry_id: guess.id, to_day: OLDER, eaten_at: sent}).entries,
      ),
    ).toEqual([[sent, false]]);
    expect(
      times(
        copy(app, {entry_id: guessWater.id, to_day: OLDER, eaten_at: sent})
          .water,
      ),
    ).toEqual([[sent, false]]);
    const day = copy(app, {
      from_day: PAST,
      to_day: LATER,
      eaten_at: sent,
      include_water: true,
    });
    expect(times(day.entries)).toEqual([
      [sent, false],
      [sent, false],
    ]);
    expect(times(day.water)).toEqual([
      [`${LATER}T12:00:00+05:30`, true],
      [`${LATER}T20:00:00+05:30`, false],
    ]);
  });
});

describe('the time of a changed entry', () => {
  it('removes the mark for a sent time and adds it for null', () => {
    const {app} = setupFlow();
    const entry = logFood(app, {food_day: OLDER, meal: 'lunch'});
    const sent = `${OLDER}T14:20:00+05:30`;
    expect(update(app, {id: entry.id, eaten_at: sent}).entry).toMatchObject({
      eaten_at: sent,
      time_assumed: false,
    });
    expect(update(app, {id: entry.id, eaten_at: null}).entry).toMatchObject({
      eaten_at: `${OLDER}T13:30:00+05:30`,
      time_assumed: true,
    });
    const withNull = {amount: 1, unit: 'glass', eaten_at: null};
    expect(logWaterInputSchema.safeParse(withNull).success).toBe(false);
  });

  it('calculates a usual time again for a new day or meal', () => {
    const {app} = setupFlow();
    const entry = logFood(app, {food_day: OLDER, meal: 'lunch'});
    expect(update(app, {id: entry.id, meal: 'dinner'}).entry?.eaten_at).toBe(
      `${OLDER}T21:30:00+05:30`,
    );
    expect(update(app, {id: entry.id, food_day: PAST}).entry).toMatchObject({
      eaten_at: `${PAST}T21:30:00+05:30`,
      time_assumed: true,
    });
    const water = logWater(app, {food_day: OLDER});
    expect(update(app, {id: water.id, food_day: PAST}).water).toMatchObject({
      eaten_at: `${PAST}T12:00:00+05:30`,
      time_assumed: true,
    });
    expect(
      update(app, {id: water.id, eaten_at: null, food_day: DAY}).water,
    ).toMatchObject({eaten_at: `${DAY}T12:00:00+05:30`, time_assumed: true});
  });

  it('keeps the time of an edit that does not move the entry', () => {
    const {app} = setupFlow();
    const entry = logFood(app, {food_day: OLDER, meal: 'lunch'});
    app.saveSettings(
      saveSettingsInputSchema.parse({
        meal_times: [{time: '12:00', meal: 'lunch'}],
      }),
    );
    expect(
      update(app, {id: entry.id, meal: 'lunch', food_day: OLDER, amount: 2})
        .entry,
    ).toMatchObject({eaten_at: entry.eaten_at, time_assumed: true});
  });

  it('keeps an exact time when the entry moves', () => {
    const {app} = setupFlow();
    const sent = `${PAST}T08:10:00+05:30`;
    const entry = logFood(app, {eaten_at: sent, meal: 'breakfast'});
    expect(
      update(app, {id: entry.id, meal: 'dinner', food_day: OLDER}).entry,
    ).toMatchObject({eaten_at: sent, time_assumed: false});
    const water = logWater(app, {eaten_at: sent});
    expect(update(app, {id: water.id, food_day: OLDER}).water).toMatchObject({
      eaten_at: sent,
      time_assumed: false,
    });
  });
});
