import {describe, expect, it} from 'vitest';
import {
  getLogInputSchema,
  logFoodInputSchema,
  logWaterInputSchema,
} from '../../schemas/log.ts';
import {errorCode, setupFlow} from './test_helpers.ts';

const TODAY = '2026-12-27';
const PAST = '2026-12-26';
const NEXT = '2026-12-28';

type FlowApp = ReturnType<typeof setupFlow>['app'];

function logLunch(app: FlowApp, foodDay: string): string {
  const output = app.logFood(
    logFoodInputSchema.parse({
      items: [{name: 'Test Food', nutrients: {kcal: 100}}],
      food_day: foodDay,
      meal: 'lunch',
    }),
  );
  const [entry] = output.entries;
  if (entry === undefined) throw new Error('no entry');
  return entry.id;
}

function summaryStatus(app: FlowApp, foodDay: string) {
  const output = app.getLog(
    getLogInputSchema.parse({from: foodDay, view: 'entries'}),
  );
  return output.days.map(day => day.status);
}

describe('set_day', () => {
  it('returns the status that applies and the number of entries', () => {
    const {app} = setupFlow();
    logLunch(app, PAST);
    logLunch(app, PAST);
    expect(app.setDay({food_day: PAST, status: 'complete'})).toEqual({
      food_day: PAST,
      status: 'complete',
      version: 1,
      entry_count: 2,
    });
    expect(app.setDay({food_day: PAST, status: null})).toEqual({
      food_day: PAST,
      status: null,
      version: 2,
      entry_count: 2,
    });
  });

  it('accepts a fast for today without food', () => {
    const {app} = setupFlow();
    expect(app.setDay({food_day: TODAY, status: 'fast'})).toEqual({
      food_day: TODAY,
      status: 'fast',
      version: 1,
      entry_count: 0,
    });
  });

  it('refuses a status that the day cannot have', () => {
    const {app} = setupFlow();
    logLunch(app, PAST);
    expect(errorCode(() => app.setDay({food_day: PAST, status: 'fast'}))).toBe(
      'invalid_input',
    );
    expect(
      errorCode(() => app.setDay({food_day: TODAY, status: 'complete'})),
    ).toBe('invalid_input');
    expect(errorCode(() => app.setDay({food_day: NEXT, status: 'fast'}))).toBe(
      'invalid_input',
    );
  });

  it('shows the status in the day summary of get_log', () => {
    const {app} = setupFlow();
    const id = logLunch(app, PAST);
    app.setDay({food_day: PAST, status: 'complete'});
    expect(summaryStatus(app, PAST)).toEqual(['complete']);

    app.logWater(
      logWaterInputSchema.parse({amount: 1, unit: 'glass', food_day: PAST}),
    );
    app.deleteItem({id});
    expect(summaryStatus(app, PAST)).toEqual([null]);
  });

  it('drops a fast from the day summary when food is logged later', () => {
    const {app} = setupFlow();
    app.logWater(
      logWaterInputSchema.parse({amount: 1, unit: 'glass', food_day: PAST}),
    );
    app.setDay({food_day: PAST, status: 'fast'});
    expect(summaryStatus(app, PAST)).toEqual(['fast']);
    logLunch(app, PAST);
    expect(summaryStatus(app, PAST)).toEqual([null]);
  });
});
