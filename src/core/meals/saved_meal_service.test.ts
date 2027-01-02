import {describe, expect, it} from 'vitest';
import {
  FIXED_NOW,
  FixedClock,
  fakeLookup,
  fakePortions,
  foodItem,
  memoryMain,
  nutrients,
  noReplacements,
} from '../../../tests/fixtures/core.ts';
import type {FoodItem} from '../../schemas/foods.ts';
import {CrumbError} from '../contracts/errors.ts';
import {SqliteRecipeService} from '../recipes/recipe_service.ts';
import {SqliteSavedMealService} from './saved_meal_service.ts';

const ISO_NOW = new Date(FIXED_NOW).toISOString();
const FOOD_KEY = 'own:testfood01';
const OTHER_KEY = 'own:other00001';

function setup(initialFoods: FoodItem[] = [foodItem()]): {
  clock: FixedClock;
  db: ReturnType<typeof memoryMain>;
  foods: FoodItem[];
  service: SqliteSavedMealService;
} {
  const db = memoryMain();
  const clock = new FixedClock();
  const foods = [...initialFoods];
  const service = new SqliteSavedMealService({
    db,
    clock,
    foods: fakeLookup(foods),
    portions: fakePortions,
  });
  return {clock, db, foods, service};
}

function getError(action: () => unknown): CrumbError {
  try {
    action();
  } catch (error) {
    if (error instanceof CrumbError) return error;
    throw error;
  }
  throw new Error('Expected the call to throw a CrumbError.');
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Missing item at ${index}.`);
  return item;
}

function item(
  foodKey = FOOD_KEY,
  amount = 100,
  unit = 'g',
): {food_key: string; amount: number; unit: string} {
  return {food_key: foodKey, amount, unit};
}

describe('SqliteSavedMealService create and edits', () => {
  it('creates a meal with items and a summed total', () => {
    const {service} = setup();
    const meal = service.save({
      name: 'Usual breakfast',
      aliases: ['BF'],
      notes: 'weekdays',
      items: [item()],
    });
    expect(meal.id).toMatch(/^meal:[a-z0-9]{10}$/);
    expect(meal.version).toBe(1);
    expect(meal.name).toBe('Usual breakfast');
    expect(meal.aliases).toEqual(['BF']);
    expect(meal.notes).toBe('weekdays');
    expect(meal.deleted).toBe(false);
    expect(meal.created_at).toBe(ISO_NOW);
    expect(meal.updated_at).toBe(ISO_NOW);
    expect(meal.total.nutrients.kcal).toBe(100);
    const line = at(meal.items, 0);
    expect(line.id).toMatch(/^line:[a-z0-9]{10}$/);
    expect(line.name).toBe('Test Food');
    expect(line.grams).toBe(100);
    expect(line.nutrients.kcal).toBe(100);
  });

  it('needs a name and at least one item', () => {
    const {service} = setup();
    expect(getError(() => service.save({items: [item()]})).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.save({name: 'Meal'})).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.save({name: 'Meal', items: []})).code).toBe(
      'invalid_input',
    );
  });

  it('uses versions like recipes and replaces the whole item list', () => {
    const {service} = setup();
    const created = service.save({
      name: 'Breakfast',
      aliases: ['Morning'],
      notes: 'old',
      items: [item()],
    });
    const lineId = at(created.items, 0).id;

    expect(getError(() => service.save({id: created.id, name: 'x'})).code).toBe(
      'invalid_input',
    );
    const conflict = getError(() =>
      service.save({id: created.id, version: 99, name: 'x'}),
    );
    expect(conflict.code).toBe('version_conflict');
    expect(conflict.message).toMatch(/version 1/);

    const edited = service.save({
      id: created.id,
      version: 1,
      notes: null,
      items: [{food_key: FOOD_KEY, amount: 50, unit: 'g'}, {id: lineId}],
    });
    expect(edited.version).toBe(2);
    expect(edited.name).toBe('Breakfast');
    expect(edited.aliases).toEqual(['Morning']);
    expect(edited.notes).toBeNull();
    expect(edited.items).toHaveLength(2);
    expect(at(edited.items, 0).grams).toBe(50);
    expect(at(edited.items, 1).id).toBe(lineId);
    expect(at(edited.items, 1).amount).toBe(100);
    expect(edited.total.nutrients.kcal).toBe(150);

    expect(service.remove(created.id)).toBe(true);
    expect(
      getError(() => service.save({id: created.id, version: 2, name: 'New'}))
        .code,
    ).toBe('deleted');
    expect(service.restore(created.id)).toBe(true);
  });

  it('copies with a default name and fresh line IDs', () => {
    const {clock, service} = setup();
    const source = service.save({
      name: 'Breakfast',
      aliases: ['Morning'],
      notes: 'n',
      items: [item()],
    });
    clock.set('2026-12-28T09:00:00+05:30');
    const copied = service.save({copy_from: source.id});
    expect(copied.id).not.toBe(source.id);
    expect(copied.name).toBe('Breakfast (copy)');
    expect(copied.version).toBe(1);
    expect(copied.aliases).toEqual(['Morning']);
    expect(copied.notes).toBe('n');
    expect(copied.created_at).toBe(
      new Date('2026-12-28T09:00:00+05:30').toISOString(),
    );
    expect(at(copied.items, 0).id).not.toBe(at(source.items, 0).id);
    expect(at(copied.items, 0).nutrients.kcal).toBe(100);
    expect(at(service.view(source.id).items, 0).id).toBe(
      at(source.items, 0).id,
    );
  });

  it('rejects wrong ID kinds and unknown meals', () => {
    const {service} = setup();
    expect(getError(() => service.save({id: 'own:abc'})).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.save({copy_from: 'recipe:abc'})).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.view('recipe:abc')).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.remove('own:abc')).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.restore('meal:')).code).toBe('invalid_input');
    expect(getError(() => service.forLog('recipe:abc')).code).toBe(
      'invalid_input',
    );
    expect(getError(() => service.view('meal:missing')).code).toBe('not_found');
    expect(
      getError(() => service.save({id: 'meal:missing', version: 1})).code,
    ).toBe('not_found');
    expect(getError(() => service.save({copy_from: 'meal:missing'})).code).toBe(
      'not_found',
    );
  });
});

describe('SqliteSavedMealService new quantity of a line', () => {
  /** A meal with one line of 2 katori: 300 g. */
  function katoriMeal(typed: {kcal?: number} = {}) {
    const {service} = setup([
      foodItem({serving_weights: [{unit: 'katori', grams: 150}]}),
    ]);
    const meal = service.save({
      name: 'Breakfast',
      items: [{...item(FOOD_KEY, 2, 'katori'), nutrients: typed}],
    });
    const id = at(meal.items, 0).id;
    const edit = (line: {amount?: number; unit?: string}) =>
      service.save({id: meal.id, version: 1, items: [{...line, id}]});
    return {service, meal, edit};
  }

  it('calculates the new amount and unit, and the total', () => {
    const edited = katoriMeal().edit({amount: 100, unit: 'g'});
    expect(at(edited.items, 0).grams).toBe(100);
    expect(edited.total.nutrients.kcal).toBe(100);
  });

  it('scales typed kcal with a unit change', () => {
    const edited = katoriMeal({kcal: 400}).edit({amount: 100, unit: 'g'});
    expect(edited.total.nutrients.kcal).toBeCloseTo(133.333, 3);
  });

  it('writes nothing for a unit that it cannot calculate', () => {
    const {service, meal, edit} = katoriMeal();
    expect(getError(() => edit({unit: 'handful'})).code).toBe('unknown_unit');
    expect(service.view(meal.id)).toEqual(meal);
  });
});

describe('SqliteSavedMealService forLog and provider', () => {
  it('applies log changes only to the returned lines and scales by factor', () => {
    const {service} = setup([
      foodItem(),
      foodItem({
        food_key: OTHER_KEY,
        name: 'Other Food',
        nutrients: nutrients({kcal: 50, protein_g: 1, carbs_g: 5, fat_g: 1}),
      }),
    ]);
    const meal = service.save({
      name: 'Breakfast',
      items: [item(), item(OTHER_KEY, 100)],
    });
    const line1 = at(meal.items, 0);
    const line2 = at(meal.items, 1);

    const stored = service.forLog(meal.id);
    expect(stored).toHaveLength(2);
    expect(at(stored, 0).nutrients.kcal).toBe(100);
    expect(service.view(meal.id).items).toHaveLength(2);

    const doubled = service.forLog(meal.id, undefined, 2);
    expect(at(doubled, 0).amount).toBe(200);
    expect(at(doubled, 0).grams).toBe(200);
    expect(at(doubled, 0).nutrients.kcal).toBe(200);
    expect(at(doubled, 1).nutrients.kcal).toBe(100);

    const removed = service.forLog(meal.id, {remove: [line2.id]});
    expect(removed).toHaveLength(1);
    expect(at(removed, 0).id).toBe(line1.id);

    const set = service.forLog(meal.id, {
      set: [{id: line1.id, amount: 200}],
    });
    expect(at(set, 0).grams).toBe(200);
    expect(at(set, 0).nutrients.kcal).toBe(200);

    const added = service.forLog(meal.id, {add: [item(FOOD_KEY, 50)]});
    expect(added).toHaveLength(3);
    expect(at(added, 2).grams).toBe(50);
    expect(at(added, 2).nutrients.kcal).toBe(50);

    expect(service.view(meal.id).items).toHaveLength(2);
    expect(at(service.view(meal.id).items, 0).amount).toBe(100);
    expect(service.view(meal.id).version).toBe(1);

    expect(
      getError(() => service.forLog(meal.id, {remove: [line1.id, line2.id]}))
        .code,
    ).toBe('invalid_input');
    expect(
      getError(() => service.forLog(meal.id, {remove: ['line:missing']})).code,
    ).toBe('invalid_input');
  });

  it('is one per_serving food for the whole meal, and hides deleted from find', () => {
    const {service} = setup();
    const meal = service.save({
      name: 'Breakfast',
      aliases: ['Morning meal'],
      items: [item()],
    });
    const asFood = service.get(meal.id);
    expect(asFood?.food_key).toBe(meal.id);
    expect(asFood?.kind).toBe('meal');
    expect(asFood?.basis).toBe('per_serving');
    expect(asFood?.serving_grams).toBeNull();
    expect(asFood?.nutrients.kcal).toBe(100);
    expect(asFood?.flags).toEqual([]);
    expect(service.kinds).toEqual(['meal']);
    expect(service.get('recipe:abc')).toBeNull();

    service.remove(meal.id);
    expect(service.get(meal.id)?.flags).toContain('deleted');
    const omitted = service.find({
      text: 'morning',
      wordGroups: [['morning']],
      mode: 'words',
      limit: 5,
    });
    expect(omitted).toEqual([]);

    const second = service.save({
      name: 'Morning meal',
      items: [item()],
    });
    const found = service.find({
      text: 'morning',
      wordGroups: [['morning']],
      mode: 'words',
      limit: 5,
    });
    expect(found.map(food => food.food_key)).toEqual([second.id]);
  });

  it('cannot be used as an ingredient in a meal or a recipe', () => {
    const {db, foods, service} = setup();
    const meal = service.save({name: 'Usual breakfast', items: [item()]});
    const inMeal = getError(() =>
      service.save({
        name: 'Combo',
        items: [
          {
            food_key: meal.id,
            name: 'Usual breakfast line',
            amount: 1,
            unit: 'serving',
          },
        ],
      }),
    );
    expect(inMeal.code).toBe('invalid_input');
    expect(inMeal.message).toContain('Usual breakfast line');

    const recipes = new SqliteRecipeService({
      replacements: noReplacements,
      db,
      clock: new FixedClock(),
      foods: fakeLookup(foods),
      portions: fakePortions,
    });
    const inRecipe = getError(() =>
      recipes.save({
        name: 'Meal as recipe',
        ingredients: [
          {
            food_key: meal.id,
            name: 'Usual breakfast line',
            amount: 1,
            unit: 'serving',
          },
        ],
      }),
    );
    expect(inRecipe.code).toBe('invalid_input');
    expect(inRecipe.message).toContain('Usual breakfast line');
  });
});

describe('SqliteSavedMealService list and store', () => {
  it('lists by name, pages stably, filters text and includes deleted on request', () => {
    const {service} = setup();
    const zeta = service.save({
      name: 'Zeta',
      aliases: ['Favourite'],
      items: [item()],
    });
    const alpha = service.save({name: 'alpha', items: [item()]});
    const beta = service.save({name: 'Beta', items: [item()]});
    service.remove(beta.id);

    const live = service.list({include_deleted: false, limit: 10, offset: 0});
    expect(live.items.map(meal => meal.name)).toEqual(['alpha', 'Zeta']);
    expect(live.total).toBe(2);

    const paged = service.list({
      include_deleted: true,
      limit: 1,
      offset: 1,
    });
    expect(paged.items.map(meal => meal.name)).toEqual(['Beta']);
    expect(paged.total).toBe(3);

    expect(
      service
        .list({
          text: 'favourite',
          include_deleted: false,
          limit: 10,
          offset: 0,
        })
        .items.map(meal => meal.id),
    ).toEqual([zeta.id]);
    expect(
      service
        .list({
          text: 'test food',
          include_deleted: false,
          limit: 10,
          offset: 0,
        })
        .items.map(meal => meal.id),
    ).toContain(zeta.id);
    expect(service.view(beta.id).deleted).toBe(true);
    expect(service.remove(beta.id)).toBe(false);
    expect(service.restore(beta.id)).toBe(true);
    expect(service.restore(beta.id)).toBe(false);
    expect(alpha.id).not.toBe(zeta.id);
  });
});

interface MealLogOptions {
  readonly foodKey?: string | null;
  readonly logGroup?: string | null;
  readonly foodDay?: string;
  readonly eatenAt?: string | null;
  readonly deletedAt?: string | null;
}

let mealLogSequence = 0;

function addMealLog(
  db: ReturnType<typeof memoryMain>,
  mealId: string,
  options: MealLogOptions = {},
): void {
  mealLogSequence++;
  db.prepare(
    `INSERT INTO log_entries
       (id, food_day, eaten_at, meal, name, source, food_key, logged_from,
        log_group, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, 'lunch', 'Test', 'meal', ?, ?, ?, ?, ?, ?)`,
  ).run(
    `entry:meal${String(mealLogSequence).padStart(8, '0')}`,
    options.foodDay ?? '2026-12-27',
    options.eatenAt ?? null,
    options.foodKey === undefined ? FOOD_KEY : options.foodKey,
    mealId,
    options.logGroup ?? null,
    '2026-12-27T00:00:00.000Z',
    '2026-12-27T00:00:00.000Z',
    options.deletedAt ?? null,
  );
}

describe('SqliteSavedMealService usage and sort', () => {
  it('fills counts and latest log on save, view and list from logged_from', () => {
    const {db, service} = setup();
    const meal = service.save({name: 'Thali', items: [item()]});
    expect(meal).toMatchObject({times_logged: 0, last_logged: null});
    addMealLog(db, meal.id, {
      logGroup: 'group:meal1',
      eatenAt: '2026-12-27T08:00:00+05:30',
    });
    addMealLog(db, meal.id, {
      foodKey: OTHER_KEY,
      logGroup: 'group:meal1',
      eatenAt: '2026-12-27T09:00:00+05:30',
    });
    addMealLog(db, meal.id, {
      logGroup: 'group:meal2',
      eatenAt: '2026-12-27T10:00:00+05:30',
    });
    addMealLog(db, meal.id, {
      logGroup: 'group:meal3',
      eatenAt: '2026-12-27T11:00:00+05:30',
      deletedAt: '2026-12-27T12:00:00.000Z',
    });
    db.prepare(
      `INSERT INTO log_entries
         (id, food_day, eaten_at, meal, name, source, food_key, logged_from,
          created_at, updated_at)
       VALUES ('entry:oldmeal001', '2026-12-20',
               '2026-12-20T08:00:00+05:30', 'lunch', 'Old', 'meal', ?, NULL,
               '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')`,
    ).run(meal.id);

    const saved = service.save({
      id: meal.id,
      version: meal.version,
      name: 'Thali 2',
    });
    expect(saved).toMatchObject({
      times_logged: 2,
      last_logged: '2026-12-27T10:00:00+05:30',
    });
    expect(service.view(meal.id)).toMatchObject({
      times_logged: 2,
      last_logged: '2026-12-27T10:00:00+05:30',
    });
    const page = service.list({
      include_deleted: false,
      limit: 10,
      offset: 0,
    });
    expect(at(page.items, 0)).toMatchObject({
      times_logged: 2,
      last_logged: '2026-12-27T10:00:00+05:30',
    });
  });

  it('sorts by name, newest, last_eaten and most_eaten', () => {
    const {db, service} = setup();
    const alpha = service.save({name: 'alpha', items: [item()]});
    const bravo = service.save({name: 'Bravo', items: [item()]});
    const charlie = service.save({name: 'Charlie', items: [item()]});
    const delta = service.save({name: 'delta', items: [item()]});
    const echo = service.save({name: 'echo', items: [item()]});
    const setCreated = db.prepare(
      'UPDATE saved_meals SET created_at = ? WHERE id = ?',
    );
    setCreated.run('2026-12-20T00:00:00.000Z', alpha.id);
    setCreated.run('2026-12-21T00:00:00.000Z', bravo.id);
    setCreated.run('2026-12-22T00:00:00.000Z', charlie.id);
    setCreated.run('2026-12-23T00:00:00.000Z', delta.id);
    setCreated.run('2026-12-24T00:00:00.000Z', echo.id);
    addMealLog(db, alpha.id, {
      logGroup: 'group:a1',
      eatenAt: '2026-12-27T06:00:00Z',
    });
    addMealLog(db, bravo.id, {
      logGroup: 'group:b1',
      eatenAt: '2026-12-27T10:00:00+05:30',
    });
    addMealLog(db, bravo.id, {
      logGroup: 'group:b2',
      foodDay: '2026-12-20',
    });
    addMealLog(db, charlie.id, {logGroup: 'group:c1'});
    addMealLog(db, charlie.id, {logGroup: 'group:c2'});
    addMealLog(db, charlie.id, {logGroup: 'group:c3', foodDay: '2026-12-28'});
    addMealLog(db, echo.id, {
      logGroup: 'group:e1',
      foodDay: '2026-12-27',
    });

    const query = {include_deleted: false, limit: 10, offset: 0};
    expect(
      service.list({...query, sort: 'name'}).items.map(meal => meal.name),
    ).toEqual(['alpha', 'Bravo', 'Charlie', 'delta', 'echo']);
    expect(
      service.list({...query, sort: 'newest'}).items.map(meal => meal.name),
    ).toEqual(['echo', 'delta', 'Charlie', 'Bravo', 'alpha']);
    expect(
      service.list({...query, sort: 'most_eaten'}).items.map(meal => meal.name),
    ).toEqual(['Charlie', 'Bravo', 'alpha', 'echo', 'delta']);
    expect(
      service.list({...query, sort: 'last_eaten'}).items.map(meal => meal.name),
    ).toEqual(['Charlie', 'alpha', 'Bravo', 'echo', 'delta']);

    const firstPage = service.list({
      include_deleted: false,
      limit: 2,
      offset: 0,
      sort: 'most_eaten',
    });
    expect(firstPage.items.map(meal => meal.name)).toEqual([
      'Charlie',
      'Bravo',
    ]);
    expect(firstPage.total).toBe(5);
    const secondPage = service.list({
      include_deleted: false,
      limit: 2,
      offset: 2,
      sort: 'most_eaten',
    });
    expect(secondPage.items.map(meal => meal.name)).toEqual(['alpha', 'echo']);
    expect(secondPage.total).toBe(5);
  });

  it('queries counts only for the page when the sort does not use them', () => {
    const {db, service} = setup();
    service.save({name: 'Alpha', items: [item()]});
    service.save({name: 'Beta', items: [item()]});
    service.save({name: 'Gamma', items: [item()]});
    const original = db.prepare.bind(db);
    const logQueries: string[] = [];
    Object.defineProperty(db, 'prepare', {
      value: (sql: string) => {
        if (sql.includes('FROM log_entries')) logQueries.push(sql);
        return original(sql);
      },
    });
    service.list({
      include_deleted: false,
      limit: 1,
      offset: 0,
      sort: 'name',
    });
    expect((logQueries[0]?.match(/\?/g) ?? []).length).toBe(1);

    service.list({
      include_deleted: false,
      limit: 1,
      offset: 0,
      sort: 'last_eaten',
    });
    expect((logQueries[1]?.match(/\?/g) ?? []).length).toBe(3);
  });
});
