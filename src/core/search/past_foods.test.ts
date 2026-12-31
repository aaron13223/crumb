import {describe, expect, it} from 'vitest';
import {
  copyEntriesInputSchema,
  logFoodInputSchema,
  updateEntryInputSchema,
} from '../../schemas/log.ts';
import {deleteItemInputSchema} from '../../schemas/items.ts';
import {saveFoodInputSchema} from '../../schemas/foods.ts';
import type {PastFood} from '../../schemas/foods.ts';
import {setupFlow} from '../flow/test_helpers.ts';
import {soundsLike} from './past_foods.ts';

type App = ReturnType<typeof setupFlow>['app'];

function log(app: App, item: Record<string, unknown>, day = '2026-12-20') {
  const result = app.logFood(
    logFoodInputSchema.parse({items: [item], food_day: day, meal: 'lunch'}),
  );
  return result.entries[0]?.id ?? '';
}

function past(app: App, query: string): PastFood[] {
  return app.searchFood({query, limit: 5}).past_foods;
}

const NOODLES = {
  name: 'Zottigo Fire Noodles',
  amount: 1,
  unit: 'pack',
  nutrients: {kcal: 500, protein_g: 10},
};

describe('past foods', () => {
  it('finds an entry without a food key, with its newest values', () => {
    const {app} = setupFlow();
    log(app, NOODLES);
    const newest = log(
      app,
      {...NOODLES, amount: 2, nutrients: {kcal: 1000}},
      '2026-12-22',
    );
    log(app, NOODLES, '2026-12-21');
    expect(past(app, 'zottigo noodles')).toEqual([
      expect.objectContaining({
        name: 'Zottigo Fire Noodles',
        food_key: null,
        entry_id: newest,
        match: 'words',
        times_logged: 3,
        last_logged: '2026-12-22',
        amount: 2,
        unit: 'pack',
      }),
    ]);
    expect(past(app, 'zottigo noodles')[0]?.nutrients).toMatchObject({
      kcal: 1000,
      protein_g: null,
    });
  });

  it('finds an incorrect spelling of a brand, and copy_entries logs it', () => {
    const {app} = setupFlow();
    log(app, NOODLES);
    for (const query of ['zotiko', 'zotikon', 'zottigo noodels']) {
      expect(past(app, query)[0], query).toMatchObject({match: 'typo'});
    }
    const found = past(app, 'zotiko noodles')[0];
    const copy = app.copyEntries(
      copyEntriesInputSchema.parse({entry_id: found?.entry_id}),
    );
    expect(copy.entries[0]?.nutrients.kcal).toBe(500);
    const scaled = app.updateEntry(
      updateEntryInputSchema.parse({
        id: copy.entries[0]?.id,
        scale_to_kcal: 750,
      }),
    );
    expect(scaled.entry).toMatchObject({
      food_key: null,
      amount: 1.5,
      nutrients: {kcal: 750, protein_g: 15},
    });
  });

  it('gives no similar spelling if a food has the correct words', () => {
    const {app} = setupFlow();
    log(app, NOODLES);
    log(app, {...NOODLES, name: 'Zotiko Tea'});
    expect(past(app, 'zotiko').map(food => food.name)).toEqual(['Zotiko Tea']);
  });

  it('reads an amount from the words, and gives nothing for other foods', () => {
    const {app} = setupFlow();
    log(app, NOODLES);
    expect(past(app, '2 zottigo fire noodles')).toHaveLength(1);
    expect(past(app, 'lemon cake')).toEqual([]);
  });

  it('finds a catalog food by its brand, and gives its key', () => {
    const {app} = setupFlow();
    log(app, {food_key: 'demo:31', amount: 1, unit: 'bar', name: 'My bar'});
    expect(past(app, 'niblewell bar')[0]).toMatchObject({
      name: 'My bar',
      food_key: 'demo:31',
    });
  });

  it('puts the food with the most uses first', () => {
    const {app} = setupFlow();
    log(app, {...NOODLES, name: 'Zottigo Soup'}, '2026-12-25');
    log(app, NOODLES);
    log(app, NOODLES);
    expect(past(app, 'zottigo').map(food => food.name)).toEqual([
      'Zottigo Fire Noodles',
      'Zottigo Soup',
    ]);
  });

  it('gives no deleted entry, and no key of a deleted food', () => {
    const {app} = setupFlow();
    const own = app.saveFood(
      saveFoodInputSchema.parse({
        name: 'Zottigo Rice',
        nutrients: {kcal: 100},
      }),
    );
    log(app, {food_key: own.id, amount: 100, unit: 'g'});
    expect(past(app, 'zottigo rice')[0]?.food_key).toBe(own.id);
    app.deleteItem(deleteItemInputSchema.parse({id: own.id}));
    const kept = past(app, 'zottigo rice')[0];
    expect(kept?.food_key).toBeNull();
    app.deleteItem(deleteItemInputSchema.parse({id: kept?.entry_id}));
    expect(past(app, 'zottigo rice')).toEqual([]);
  });

  it('uses the kinds of the request', () => {
    const {app} = setupFlow();
    log(app, NOODLES);
    log(app, {food_key: 'demo:16', amount: 100, unit: 'g'});
    const search = (query: string, kind: 'own' | 'catalog') =>
      app.searchFood({query, limit: 5, kinds: [kind]}).past_foods.length;
    expect(search('zottigo', 'own')).toBe(0);
    expect(search('banana', 'own')).toBe(0);
    expect(search('banana', 'catalog')).toBe(1);
  });
});

describe('soundsLike', () => {
  it('accepts a different spelling, but not a different short word', () => {
    expect(soundsLike('zottigo', 'zotiko')).toBe(true);
    expect(soundsLike('zottigo', 'zotikon')).toBe(true);
    expect(soundsLike('roast', 'toast')).toBe(false);
    expect(soundsLike('dal', 'tal')).toBe(false);
    expect(soundsLike('rice', 'ride')).toBe(false);
    expect(soundsLike('100', '1000')).toBe(false);
  });
});
