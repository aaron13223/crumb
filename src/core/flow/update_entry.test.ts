import {describe, expect, it} from 'vitest';
import {getItemInputSchema} from '../../schemas/items.ts';
import {
  logFoodInputSchema,
  logWaterInputSchema,
  updateEntryInputSchema,
} from '../../schemas/log.ts';
import {crumbError, errorCode, setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';

function logFood(
  app: ReturnType<typeof setupFlow>['app'],
  items: unknown[],
): ReturnType<typeof logFoodInputSchema.parse> extends never
  ? never
  : ReturnType<typeof app.logFood> {
  return app.logFood(
    logFoodInputSchema.parse({items, food_day: DAY, meal: 'lunch'}),
  );
}

function update(
  app: ReturnType<typeof setupFlow>['app'],
  data: Record<string, unknown>,
): ReturnType<typeof app.updateEntry> {
  return app.updateEntry(updateEntryInputSchema.parse(data));
}

function getItem(
  app: ReturnType<typeof setupFlow>['app'],
  id: string,
): ReturnType<typeof app.getItem> {
  return app.getItem(getItemInputSchema.parse({id}));
}

describe('updateEntry food amounts, units and grams', () => {
  it('scales grams and nutrients for a new amount in the same unit', () => {
    const {app} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori'},
    ]);
    const id = logged.entries[0]?.id ?? '';
    const result = update(app, {id, amount: 2});
    expect(result.entry).toMatchObject({
      amount: 2,
      unit: 'katori',
      grams: 300,
      food_key: 'demo:2',
    });
    expect(result.entry?.nutrients.kcal).toBe(390);
    expect(result.entry?.nutrients.fibre_g).toBeNull();
    expect(result.days).toHaveLength(1);
    expect(result.days[0]?.total.nutrients.kcal).toBe(390);
  });

  it('gives new values for a new unit and for grams', () => {
    const {app} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori'},
    ]);
    const id = logged.entries[0]?.id ?? '';

    const byUnit = update(app, {id, amount: 250, unit: 'g'});
    expect(byUnit.entry).toMatchObject({amount: 250, unit: 'g', grams: 250});
    expect(byUnit.entry?.nutrients.kcal).toBe(325);

    const byGrams = update(app, {id, grams: 100});
    expect(byGrams.entry).toMatchObject({grams: 100});
    expect(byGrams.entry?.nutrients.kcal).toBe(130);
  });

  it('uses grams when the unit is unknown and grams are sent', () => {
    const {app} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori'},
    ]);
    const result = update(app, {
      id: logged.entries[0]?.id ?? '',
      unit: 'spaceship',
      grams: 100,
    });
    expect(result.entry).toMatchObject({unit: 'spaceship', grams: 100});
    expect(result.entry?.nutrients.kcal).toBe(130);
  });

  it('takes a new food for a new amount and unit together', () => {
    const {app} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori'},
    ]);
    const result = update(app, {
      id: logged.entries[0]?.id ?? '',
      food_key: 'demo:1',
      amount: 2,
      unit: 'bowl',
    });
    expect(result.entry).toMatchObject({
      food_key: 'demo:1',
      name: 'Dal',
      amount: 2,
      unit: 'bowl',
      grams: 500,
    });
    expect(result.entry?.nutrients.kcal).toBe(550);
  });

  it('gives unknown_unit asking for nutrients when no calculation is possible', () => {
    const {app, main} = setupFlow();
    const logged = logFood(app, [
      {name: 'Mystery Soup', amount: 1, unit: 'bowl', nutrients: {kcal: 200}},
    ]);
    const id = logged.entries[0]?.id ?? '';
    const error = crumbError(() => update(app, {id, unit: 'spaceship'}));
    expect(error?.code).toBe('unknown_unit');
    expect(error?.message).toMatch(/nutrients/i);
    const unchanged = getItem(app, id);
    expect(unchanged.entry?.unit).toBe('bowl');
    expect(main.prepare('SELECT count(*) FROM log_entries').pluck().get()).toBe(
      1,
    );
  });

  it('takes a new food_key for the old amount and unit', () => {
    const {app} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori'},
    ]);
    const result = update(app, {
      id: logged.entries[0]?.id ?? '',
      food_key: 'demo:1',
    });
    expect(result.entry).toMatchObject({
      food_key: 'demo:1',
      name: 'Dal',
      source: 'catalog',
      amount: 1,
      unit: 'katori',
      grams: 150,
    });
    expect(result.entry?.nutrients.kcal).toBe(165);
  });

  it('lays stated nutrients over the calculated values and marks stated', () => {
    const {app} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori'},
    ]);
    const result = update(app, {
      id: logged.entries[0]?.id ?? '',
      amount: 2,
      nutrients: {kcal: 500, fat_g: null},
    });
    expect(result.entry?.nutrients.kcal).toBe(500);
    expect(result.entry?.nutrients.fat_g).toBeNull();
    expect(result.entry?.nutrients.protein_g).toBe(19.5);
    expect(result.entry?.flags).toContain('stated');
  });

  it('gives the usual time for eaten_at null and clears exact_words', () => {
    const {app} = setupFlow();
    const logged = logFood(app, [{words: 'dal', amount: 1, unit: 'katori'}]);
    const result = update(app, {
      id: logged.entries[0]?.id ?? '',
      eaten_at: null,
      exact_words: null,
    });
    expect(result.entry?.time_assumed).toBe(true);
    // The usual lunch time, 13:30, is later than now.
    expect(result.entry?.eaten_at).toBe('2026-12-27T13:05:00+05:30');
    expect(result.entry?.exact_words).toBeNull();
  });

  it('clears grams when grams is sent as null', () => {
    const {app} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori'},
    ]);
    const result = update(app, {
      id: logged.entries[0]?.id ?? '',
      grams: null,
    });
    expect(result.entry?.grams).toBeNull();
    expect(result.entry?.nutrients.kcal).toBe(195);
  });
});

describe('updateEntry new quantity of the same food', () => {
  function logged(items: unknown[]) {
    const {app} = setupFlow();
    return {app, id: logFood(app, items).entries[0]?.id ?? ''};
  }

  const typed = {
    food_key: 'demo:2',
    amount: 300,
    unit: 'g',
    nutrients: {kcal: 400},
  };

  it('scales a typed kcal for a new amount with its unit', () => {
    const {app, id} = logged([typed]);
    const result = update(app, {id, unit: 'g', amount: 100});
    expect(result.entry).toMatchObject({amount: 100, unit: 'g', grams: 100});
    expect(result.entry?.nutrients.kcal).toBe(133.333);
    expect(result.entry?.flags).toContain('stated');
  });

  it('calculates from the food when the food_key is sent again', () => {
    const {app, id} = logged([typed]);
    const result = update(app, {id, food_key: 'demo:2', amount: 100});
    expect(result.entry?.nutrients.kcal).toBe(130);
    expect(result.entry?.flags).not.toContain('stated');
  });

  it('makes the amount of a g entry follow new grams', () => {
    const {app, id} = logged([typed]);
    const result = update(app, {id, grams: 150});
    expect(result.entry).toMatchObject({amount: 150, unit: 'g', grams: 150});
    expect(result.entry?.nutrients.kcal).toBe(200);
  });

  it('keeps the amount of a katori entry for new grams', () => {
    const {app, id} = logged([{food_key: 'demo:2', amount: 2, unit: 'katori'}]);
    const result = update(app, {id, grams: 100});
    expect(result.entry).toMatchObject({
      amount: 2,
      unit: 'katori',
      grams: 100,
    });
    expect(result.entry?.nutrients.kcal).toBe(130);
  });

  it('gives the grams and the nutrients of a new unit', () => {
    const {app, id} = logged([{food_key: 'demo:1', amount: 1, unit: 'katori'}]);
    const result = update(app, {id, unit: 'bowl'});
    expect(result.entry).toMatchObject({amount: 1, unit: 'bowl', grams: 250});
    expect(result.entry?.nutrients.kcal).toBe(275);
  });

  it('changes a weight of an entry without a food', () => {
    const {app, id} = logged([
      {name: 'Soup', amount: 300, unit: 'g', nutrients: {kcal: 300}},
    ]);
    const inGrams = update(app, {id, amount: 100});
    expect(inGrams.entry?.nutrients.kcal).toBe(100);
    const inKilograms = update(app, {id, amount: 0.1, unit: 'kg'});
    expect(inKilograms.entry).toMatchObject({
      amount: 0.1,
      unit: 'kg',
      grams: 100,
    });
    expect(inKilograms.entry?.nutrients.kcal).toBe(100);
  });

  it('saves only the sent nutrients for a unit without a calculation', () => {
    const {app, id} = logged([{food_key: 'demo:2', amount: 1, unit: 'katori'}]);
    expect(errorCode(() => update(app, {id, unit: 'spaceship'}))).toBe(
      'unknown_unit',
    );
    const result = update(app, {
      id,
      unit: 'spaceship',
      nutrients: {kcal: 90},
    });
    expect(result.entry).toMatchObject({unit: 'spaceship', grams: null});
    expect(result.entry?.nutrients.kcal).toBe(90);
    expect(result.entry?.nutrients.protein_g).toBeNull();
  });

  it('keeps the proportion of a recipe that was logged with changes', () => {
    const {app} = setupFlow();
    const {recipe} = app.saveRecipe({
      name: 'My Dal',
      servings: 2,
      cooked_grams: 300,
      ingredients: [
        {food_key: 'demo:1', amount: 150, unit: 'g'},
        {food_key: 'demo:2', amount: 150, unit: 'g'},
      ],
    });
    const entry = logFood(app, [
      {
        food_key: recipe.id,
        amount: 1,
        unit: 'serving',
        changes: {remove: [recipe.ingredients[1]?.id ?? '']},
      },
    ]).entries[0];
    const result = update(app, {id: entry?.id ?? '', grams: 75});
    expect(entry?.grams).toBe(150);
    expect(result.entry?.nutrients.kcal).toBe(41.25);
  });

  it('does not change the values for an edit of other fields', () => {
    const {app, id} = logged([typed]);
    const before = getItem(app, id).entry;
    const result = update(app, {id, name: 'Dinner dal'});
    expect(result.entry).toMatchObject({
      amount: 300,
      unit: 'g',
      grams: 300,
      nutrients: before?.nutrients,
      flags: before?.flags,
    });
  });
});

describe('updateEntry learn, days and deleted entries', () => {
  it('learns exact_words with the new food key as corrected', () => {
    const {app, main} = setupFlow();
    const logged = logFood(app, [{words: 'dal', amount: 1, unit: 'katori'}]);
    const id = logged.entries[0]?.id ?? '';
    const result = update(app, {id, food_key: 'demo:2', learn: true});
    expect(result.entry?.food_key).toBe('demo:2');
    expect(
      main
        .prepare(
          'SELECT words, food_key, corrected FROM learned_names WHERE words = ?',
        )
        .get('dal'),
    ).toEqual({words: 'dal', food_key: 'demo:2', corrected: 1});
  });

  it('rejects learn without a new food key or exact_words without changes', () => {
    const {app, main} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori', exact_words: 'dal'},
    ]);
    const id = logged.entries[0]?.id ?? '';
    const learnedBefore = main
      .prepare('SELECT count(*) FROM learned_names')
      .pluck()
      .get();
    expect(errorCode(() => update(app, {id, learn: true}))).toBe(
      'invalid_input',
    );
    expect(
      errorCode(() =>
        update(app, {
          id,
          food_key: 'demo:1',
          exact_words: null,
          learn: true,
        }),
      ),
    ).toBe('invalid_input');
    expect(getItem(app, id).entry?.food_key).toBe('demo:2');
    expect(
      main.prepare('SELECT count(*) FROM learned_names').pluck().get(),
    ).toBe(learnedBefore);
  });

  it('does not move food_day for eaten_at, but moves it for food_day', () => {
    const {app} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori'},
    ]);
    const id = logged.entries[0]?.id ?? '';

    const movedTime = update(app, {
      id,
      eaten_at: '2026-12-28T01:30:00+05:30',
    });
    expect(movedTime.entry?.food_day).toBe(DAY);
    expect(movedTime.entry?.eaten_at).toBe('2026-12-28T01:30:00+05:30');
    expect(movedTime.days).toHaveLength(1);
    expect(movedTime.days[0]?.food_day).toBe(DAY);

    const movedDay = update(app, {id, food_day: '2026-12-28'});
    expect(movedDay.entry?.food_day).toBe('2026-12-28');
    expect(movedDay.days.map(day => day.food_day)).toEqual([DAY, '2026-12-28']);
    expect(movedDay.days[0]?.entry_count).toBe(0);
    expect(movedDay.days[1]?.entry_count).toBe(1);
  });

  it('rejects a deleted entry and an unknown entry', () => {
    const {app} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori'},
    ]);
    const id = logged.entries[0]?.id ?? '';
    app.deleteItem({id});
    expect(errorCode(() => update(app, {id, amount: 2}))).toBe('deleted');
    expect(
      errorCode(() => update(app, {id: 'entry:missing00', amount: 2})),
    ).toBe('not_found');
  });

  it('returns the same stored answer for a repeated update key', () => {
    const {app, main} = setupFlow();
    const logged = logFood(app, [
      {food_key: 'demo:2', amount: 1, unit: 'katori'},
    ]);
    const id = logged.entries[0]?.id ?? '';
    const request = updateEntryInputSchema.parse({
      id,
      amount: 2,
      repeat_key: 'update-once',
    });
    const first = app.updateEntry(request);
    expect(first.days[0]?.total.nutrients.kcal).toBe(390);
    logFood(app, [{food_key: 'demo:1', amount: 1, unit: 'katori'}]);
    const again = app.updateEntry(request);
    expect(again).toEqual(first);
    expect(again.days[0]?.total.nutrients.kcal).toBe(390);
    expect(main.prepare('SELECT count(*) FROM log_entries').pluck().get()).toBe(
      2,
    );
    const conflict = crumbError(() => app.updateEntry({...request, amount: 3}));
    expect(conflict?.code).toBe('repeat_conflict');
  });
});

describe('updateEntry water', () => {
  function addWater(app: ReturnType<typeof setupFlow>['app']): string {
    return app.logWater(
      logWaterInputSchema.parse({
        amount: 1,
        unit: 'glass',
        food_day: DAY,
      }),
    ).entry.id;
  }

  it('changes ml from amount and unit, with ml as the default', () => {
    const {app} = setupFlow();
    const id = addWater(app);
    expect(update(app, {id, amount: 500}).water?.ml).toBe(500);
    expect(update(app, {id, amount: 2, unit: 'glass'}).water?.ml).toBe(500);
    const day = update(app, {id, amount: 1, unit: 'l'}).days[0];
    expect(day?.water_ml).toBe(1000);
  });

  it('moves the water day and keeps eaten_at from moving it', () => {
    const {app} = setupFlow();
    const id = addWater(app);
    const movedTime = update(app, {
      id,
      eaten_at: '2026-12-28T01:00:00+05:30',
    });
    expect(movedTime.water?.food_day).toBe(DAY);
    expect(movedTime.days).toHaveLength(1);
    const movedDay = update(app, {id, food_day: '2026-12-28'});
    expect(movedDay.days.map(day => day.food_day)).toEqual([DAY, '2026-12-28']);
    expect(movedDay.days[0]?.water_ml).toBeNull();
    expect(movedDay.days[1]?.water_ml).toBe(250);
  });

  it('rejects food fields and meal for a water ID', () => {
    const {app} = setupFlow();
    const id = addWater(app);
    const invalid = [
      {name: 'Water'},
      {meal: 'lunch'},
      {food_key: 'demo:1'},
      {grams: 250},
      {nutrients: {kcal: 0}},
      {learn: true},
    ];
    for (const fields of invalid) {
      expect(errorCode(() => update(app, {id, ...fields}))).toBe(
        'invalid_input',
      );
    }
    expect(getItem(app, id).water?.ml).toBe(250);
  });

  it('reports unknown water units and unknown IDs', () => {
    const {app} = setupFlow();
    const id = addWater(app);
    expect(errorCode(() => update(app, {id, amount: 1, unit: 'cup'}))).toBe(
      'unknown_unit',
    );
    expect(
      errorCode(() => update(app, {id: 'water:missing00', amount: 2})),
    ).toBe('not_found');
  });
});

describe('updateEntry of an entry without an amount', () => {
  it('reads the missing amount as one usual portion', () => {
    const {app} = setupFlow();
    const entry = logFood(app, [{food_key: 'demo:2'}]).entries[0];
    expect(entry).toMatchObject({amount: null, grams: 150});
    const id = entry?.id ?? '';
    const two = update(app, {id, amount: 2}).entry;
    expect(two).toMatchObject({grams: 300, nutrients: {kcal: 390}});
    const three = update(app, {id, amount: 3}).entry;
    expect(three).toMatchObject({grams: 450, nutrients: {kcal: 585}});
  });
});
