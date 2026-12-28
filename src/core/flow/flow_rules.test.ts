/** @fileoverview Rules that are easy to break when services are joined. */
import {describe, expect, it} from 'vitest';
import {logFoodInputSchema} from '../../schemas/log.ts';
import type {LogItem} from '../../schemas/log.ts';
import {crumbError, errorCode, setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';

function food(items: LogItem[], extra: Record<string, unknown> = {}) {
  return logFoodInputSchema.parse({
    food_day: DAY,
    meal: 'lunch',
    items,
    ...extra,
  });
}

describe('repeat keys and unsure answers', () => {
  it('lets the client send its choice with the same repeat_key', () => {
    const {app} = setupFlow();
    const unsure = app.logFood(
      food([{words: 'granola', amount: 50, unit: 'g'}], {repeat_key: 'k1'}),
    );
    expect(unsure.logged).toBe(false);
    const chosen = food([{food_key: 'demo:1', amount: 50, unit: 'g'}], {
      repeat_key: 'k1',
    });
    const first = app.logFood(chosen);
    expect(first.logged).toBe(true);
    expect(app.logFood(chosen)).toEqual(first);
    expect(
      app.getLog({
        from: DAY,
        to: DAY,
        view: 'entries',
        include_deleted: false,
        limit: 50,
      }).entries,
    ).toHaveLength(1);
  });
});

describe('stated values', () => {
  it('are refused for a saved meal, because each food would get them', () => {
    const {app} = setupFlow();
    const meal = app.saveMeal({
      name: 'Two Foods',
      items: [
        {food_key: 'demo:1', amount: 100, unit: 'g'},
        {food_key: 'demo:2', amount: 100, unit: 'g'},
      ],
    });
    const error = crumbError(() =>
      app.logFood(food([{food_key: meal.id, nutrients: {kcal: 500}}])),
    );
    expect(error?.code).toBe('invalid_input');
    expect(
      errorCode(() => app.logFood(food([{food_key: meal.id, grams: 200}]))),
    ).toBe('unknown_unit');
  });

  it('are enough for a food_key whose unit is not known', () => {
    const {app} = setupFlow();
    const answer = app.logFood(
      food([
        {food_key: 'demo:1', amount: 1, unit: 'bucket', nutrients: {kcal: 300}},
      ]),
    );
    expect(answer.entries[0]).toMatchObject({
      food_key: 'demo:1',
      amount: 1,
      unit: 'bucket',
      grams: null,
      source: 'stated',
    });
    expect(answer.entries[0]?.nutrients.kcal).toBe(300);
    expect(answer.entries[0]?.nutrients.protein_g).toBeNull();
  });
});

describe('updateEntry', () => {
  it('does not keep the old grams for a new unit that is not known', () => {
    const {app} = setupFlow();
    const id =
      app.logFood(food([{food_key: 'demo:1', amount: 150, unit: 'g'}]))
        .entries[0]?.id ?? '';
    expect(
      errorCode(() => app.updateEntry({id, amount: 2, unit: 'bucket'})),
    ).toBe('unknown_unit');
    expect(errorCode(() => app.updateEntry({id, unit: 'bucket'}))).toBe(
      'unknown_unit',
    );
  });
});

describe('copying', () => {
  it('copies a water entry that is named by its ID', () => {
    const {app} = setupFlow();
    const {entry} = app.logWater({amount: 500, unit: 'ml', food_day: DAY});
    const copied = app.copyEntries({
      entry_id: entry.id,
      to_day: '2026-12-26',
      include_water: false,
    });
    expect(copied.water).toHaveLength(1);
    expect(copied.day.water_ml).toBe(500);
  });
});

describe('a food that was logged before', () => {
  it('stays sure, and an amount of one log is not taken for the next', () => {
    const {app} = setupFlow();
    const first = app.logFood(food([{words: 'banana', amount: 2}]));
    expect(first.logged).toBe(true);
    expect(app.searchFood({query: 'banana', amount: 2, limit: 5}).sure).toBe(
      true,
    );
    const next = app.logFood(food([{words: 'banana'}]));
    expect(next.logged).toBe(true);
    expect(next.entries[0]?.grams).toBe((first.entries[0]?.grams ?? 0) / 2);
  });
});
