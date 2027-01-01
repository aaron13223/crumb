import {describe, expect, it} from 'vitest';
import type {OwnFood} from '../../schemas/foods.ts';
import type {Image} from '../../schemas/images.ts';
import type {Recipe} from '../../schemas/recipes.ts';
import {
  deleteItemInputSchema,
  getItemInputSchema,
  restoreItemInputSchema,
} from '../../schemas/items.ts';
import {logFoodInputSchema, logWaterInputSchema} from '../../schemas/log.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {ImageService} from '../contracts/images.ts';
import type {ListQuery, Page} from '../contracts/items.ts';
import {errorCode, setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';

function get(
  app: ReturnType<typeof setupFlow>['app'],
  data: Record<string, unknown>,
): ReturnType<typeof app.getItem> {
  return app.getItem(getItemInputSchema.parse(data));
}

function remove(
  app: ReturnType<typeof setupFlow>['app'],
  id: string,
): ReturnType<typeof app.deleteItem> {
  return app.deleteItem(deleteItemInputSchema.parse({id}));
}

function restore(
  app: ReturnType<typeof setupFlow>['app'],
  id: string,
): ReturnType<typeof app.restoreItem> {
  return app.restoreItem(restoreItemInputSchema.parse({id}));
}

function logEntry(
  app: ReturnType<typeof setupFlow>['app'],
): ReturnType<typeof app.logFood> {
  return app.logFood(
    logFoodInputSchema.parse({
      items: [{food_key: 'demo:2', amount: 1, unit: 'katori'}],
      food_day: DAY,
      meal: 'lunch',
    }),
  );
}

function addWater(
  app: ReturnType<typeof setupFlow>['app'],
): ReturnType<typeof app.logWater> {
  return app.logWater(
    logWaterInputSchema.parse({amount: 1, unit: 'glass', food_day: DAY}),
  );
}

function saveMenu(
  app: ReturnType<typeof setupFlow>['app'],
): ReturnType<typeof app.saveMenuItem> {
  return app.saveMenuItem({
    restaurant: {name: 'Cafe One'},
    name: 'Masala Toast',
    sizes: [
      {
        label: 'Regular',
        grams: 100,
        nutrients: {kcal: 300, protein_g: 10},
        source: {kind: 'menu_photo', checked_on: DAY},
      },
    ],
  });
}

describe('getItem', () => {
  it('returns one item by the kind of its ID and reports total 1', () => {
    const {app} = setupFlow();
    const own = app.saveFood({name: 'My Toast', nutrients: {kcal: 100}});
    const recipe = app.saveRecipe({
      name: 'My Dal',
      servings: 2,
      ingredients: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    }).recipe;
    const meal = app.saveMeal({
      name: 'Usual Dal',
      items: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    });
    const menu = saveMenu(app);
    const entry = logEntry(app).entries[0];
    const water = addWater(app).entry;

    const food = get(app, {id: 'demo:1'});
    expect(food.food?.name).toBe('Dal');
    expect(food.total).toBe(1);
    expect(get(app, {id: 'usda:101'}).food?.name).toBe('Broccoli, raw');
    expect(get(app, {id: own.id}).own_foods?.[0]?.name).toBe('My Toast');
    expect(get(app, {id: recipe.id}).recipes?.[0]?.name).toBe('My Dal');
    expect(get(app, {id: meal.id}).saved_meals?.[0]?.name).toBe('Usual Dal');
    expect(get(app, {id: menu.id}).menu_items?.[0]?.name).toBe('Masala Toast');
    expect(
      get(app, {id: menu.sizes[0]?.food.food_key ?? ''}).menu_items,
    ).toHaveLength(1);
    expect(get(app, {id: entry?.id ?? ''}).entry?.name).toBe('Dal Tadka');
    expect(get(app, {id: water.id}).water?.ml).toBe(250);
  });

  it('scales a recipe view without writing and refuses scale elsewhere', () => {
    const {app, main} = setupFlow();
    const recipe = app.saveRecipe({
      name: 'My Dal',
      servings: 2,
      ingredients: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    }).recipe;
    const scaled = get(app, {id: recipe.id, scale: {servings: 1}});
    expect(scaled.recipes?.[0]?.servings).toBe(1);
    expect(scaled.recipes?.[0]?.ingredients[0]?.amount).toBe(75);
    expect(scaled.total).toBe(1);
    expect(
      main
        .prepare('SELECT servings FROM recipes WHERE id = ?')
        .pluck()
        .get(recipe.id),
    ).toBe(2);

    const own = app.saveFood({name: 'My Toast', nutrients: {kcal: 100}});
    expect(errorCode(() => get(app, {id: own.id, scale: {factor: 2}}))).toBe(
      'invalid_input',
    );
    expect(
      errorCode(() => get(app, {list: 'recipe', scale: {factor: 2}})),
    ).toBe('invalid_input');
  });

  it('lists one kind with text, limit, offset and deleted items', () => {
    const {app} = setupFlow();
    const first = app.saveFood({name: 'Apple Toast', nutrients: {kcal: 100}});
    app.saveFood({name: 'Banana Toast', nutrients: {kcal: 100}});
    app.deleteItem({id: first.id});

    const live = get(app, {list: 'own'});
    expect(live.total).toBe(1);
    expect(live.own_foods?.map(item => item.name)).toEqual(['Banana Toast']);

    const all = get(app, {
      list: 'own',
      include_deleted: true,
      limit: 1,
      offset: 1,
    });
    expect(all.total).toBe(2);
    expect(all.own_foods).toHaveLength(1);

    expect(
      get(app, {list: 'own', text: 'apple', include_deleted: true}).total,
    ).toBe(1);
    expect(get(app, {list: 'recipe'}).total).toBe(0);
    expect(get(app, {list: 'meal'}).total).toBe(0);
    const menu = saveMenu(app);
    expect(get(app, {list: 'menu'}).menu_items?.[0]?.id).toBe(menu.id);
  });

  it('returns unknown items as not_found', () => {
    const {app} = setupFlow();
    expect(errorCode(() => get(app, {id: 'demo:999'}))).toBe('not_found');
    expect(errorCode(() => get(app, {id: 'own:missing00'}))).toBe('not_found');
    expect(errorCode(() => get(app, {id: 'entry:missing00'}))).toBe(
      'not_found',
    );
    expect(errorCode(() => get(app, {id: 'water:missing00'}))).toBe(
      'not_found',
    );
  });
});

describe('deleteItem and restoreItem', () => {
  it('deletes and restores an entry with day totals around it', () => {
    const {app} = setupFlow();
    const id = logEntry(app).entries[0]?.id ?? '';
    const deleted = remove(app, id);
    expect(deleted).toMatchObject({
      id,
      deleted: true,
      changed: true,
      name: 'Dal Tadka',
    });
    expect(deleted.day?.entry_count).toBe(0);

    const again = remove(app, id);
    expect(again.changed).toBe(false);
    expect(again.deleted).toBe(true);

    const restored = restore(app, id);
    expect(restored).toMatchObject({deleted: false, changed: true});
    expect(restored.day?.entry_count).toBe(1);
    expect(restored.day?.total.nutrients.kcal).toBe(195);
    expect(restore(app, id).changed).toBe(false);
  });

  it('deletes and restores water with water totals around it', () => {
    const {app} = setupFlow();
    const id = addWater(app).entry.id;
    const deleted = remove(app, id);
    expect(deleted).toMatchObject({
      deleted: true,
      changed: true,
      name: 'Water',
    });
    expect(deleted.day?.water_ml).toBeNull();
    const restored = restore(app, id);
    expect(restored.deleted).toBe(false);
    expect(restored.day?.water_ml).toBe(250);
  });

  it('deletes and restores own foods, recipes, saved meals and menu items', () => {
    const {app} = setupFlow();
    const own = app.saveFood({name: 'My Toast', nutrients: {kcal: 100}});
    const recipe = app.saveRecipe({
      name: 'My Dal',
      servings: 1,
      ingredients: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    }).recipe;
    const meal = app.saveMeal({
      name: 'Usual Dal',
      items: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    });
    const menu = saveMenu(app);

    for (const id of [own.id, recipe.id, meal.id, menu.id]) {
      const deleted = remove(app, id);
      expect(deleted).toMatchObject({id, deleted: true, changed: true});
      expect(deleted.day).toBeNull();
      expect(remove(app, id).changed).toBe(false);
      const restored = restore(app, id);
      expect(restored).toMatchObject({id, deleted: false, changed: true});
      expect(restore(app, id).changed).toBe(false);
    }
    expect(get(app, {id: own.id}).own_foods?.[0]?.deleted).toBe(false);
    expect(get(app, {id: menu.id}).menu_items?.[0]?.active).toBe(true);
  });

  it('deactivates a menu item on delete and finds it again after restore', () => {
    const {app} = setupFlow();
    const menu = saveMenu(app);
    const foodKey = menu.sizes[0]?.food.food_key ?? '';
    const found = (): boolean =>
      app
        .searchFood({query: 'Masala Toast', limit: 5})
        .candidates.some(candidate => candidate.food.food_key === foodKey);

    expect(found()).toBe(true);
    const deleted = remove(app, menu.id);
    expect(deleted.deleted).toBe(true);
    expect(get(app, {id: menu.id}).menu_items?.[0]?.active).toBe(false);
    expect(found()).toBe(false);
    restore(app, menu.id);
    expect(found()).toBe(true);
  });

  it('refuses to delete or restore catalog foods', () => {
    const {app} = setupFlow();
    expect(errorCode(() => app.deleteItem({id: 'demo:1'}))).toBe(
      'invalid_input',
    );
    expect(errorCode(() => app.restoreItem({id: 'demo:1'}))).toBe(
      'invalid_input',
    );
    expect(errorCode(() => app.deleteItem({id: 'usda:101'}))).toBe(
      'invalid_input',
    );
    expect(errorCode(() => app.restoreItem({id: 'usda:101'}))).toBe(
      'invalid_input',
    );
  });

  it('reports unknown IDs as not_found', () => {
    const {app} = setupFlow();
    expect(errorCode(() => remove(app, 'entry:missing00'))).toBe('not_found');
    expect(errorCode(() => restore(app, 'water:missing00'))).toBe('not_found');
    expect(errorCode(() => remove(app, 'own:missing00'))).toBe('not_found');
    expect(errorCode(() => remove(app, 'menu:none/none'))).toBe('not_found');
  });
});

function fakeImageService(images: Map<string, Image>): ImageService {
  const find = (id: string): Image => {
    const image = images.get(id);
    if (image === undefined) {
      throw new CrumbError('not_found', `Image ${id} was not found.`);
    }
    return image;
  };
  return {
    add() {
      throw new CrumbError('invalid_input', 'Not used in this test.');
    },
    get: find,
    setCaption() {
      throw new CrumbError('invalid_input', 'Not used in this test.');
    },
    remove(id) {
      const image = find(id);
      if (image.deleted) return false;
      images.set(id, {...image, deleted: true});
      return true;
    },
    restore(id) {
      const image = find(id);
      if (!image.deleted) return false;
      images.set(id, {...image, deleted: false});
      return true;
    },
    setLinks() {},
    forTargets(targetIds) {
      return new Map(targetIds.map(id => [id, []]));
    },
    keep() {},
    copyLinks() {},
    relink() {
      return {deleted: [], gone: []};
    },
    expired() {
      return [];
    },
    purge() {},
    ids() {
      return [...images.keys()];
    },
  };
}

function injectImages(
  app: ReturnType<typeof setupFlow>['app'],
  images: ImageService,
): void {
  const holder = app as unknown as {deps: {images: ImageService}};
  holder.deps.images = images;
}

describe('image items and list queries', () => {
  it('reads, deletes and restores an image through the image service', () => {
    const {app} = setupFlow();
    const cover: Image = {
      id: 'image:cover00001',
      width: 100,
      height: 200,
      bytes: 3000,
      caption: 'Cover',
      deleted: false,
      created_at: '2026-12-27T08:00:00.000Z',
      updated_at: '2026-12-27T08:00:00.000Z',
    };
    const noCaption: Image = {...cover, id: 'image:nocap00001', caption: null};
    injectImages(
      app,
      fakeImageService(
        new Map([
          [cover.id, cover],
          [noCaption.id, noCaption],
        ]),
      ),
    );

    expect(get(app, {id: cover.id})).toEqual({image: cover, total: 1});
    expect(remove(app, cover.id)).toEqual({
      id: cover.id,
      deleted: true,
      changed: true,
      name: 'Cover',
      version: null,
      day: null,
    });
    expect(get(app, {id: cover.id}).image?.deleted).toBe(true);
    expect(restore(app, cover.id)).toMatchObject({
      id: cover.id,
      deleted: false,
      changed: true,
      name: 'Cover',
      day: null,
    });
    expect(restore(app, cover.id).changed).toBe(false);
    expect(remove(app, noCaption.id).name).toBe('Image');
    expect(errorCode(() => get(app, {id: 'image:missing001'}))).toBe(
      'not_found',
    );
  });

  it('passes sort and tag to the item list', () => {
    const {app} = setupFlow();
    const holder = app as unknown as {
      deps: {
        foods: {list: (query: ListQuery) => Page<OwnFood>};
        recipes: {list: (query: ListQuery) => Page<Recipe>};
      };
    };
    let foodQuery: ListQuery | undefined;
    let recipeQuery: ListQuery | undefined;
    holder.deps.foods.list = query => {
      foodQuery = query;
      return {items: [], total: 0};
    };
    holder.deps.recipes.list = query => {
      recipeQuery = query;
      return {items: [], total: 0};
    };

    app.getItem(
      getItemInputSchema.parse({list: 'own', sort: 'last_eaten', offset: 3}),
    );
    expect(foodQuery).toEqual({
      sort: 'last_eaten',
      include_deleted: false,
      limit: 25,
      offset: 3,
    });

    app.getItem(
      getItemInputSchema.parse({
        list: 'recipe',
        sort: 'most_eaten',
        tag: 'quick',
      }),
    );
    expect(recipeQuery).toEqual({
      sort: 'most_eaten',
      tag: 'quick',
      include_deleted: false,
      limit: 25,
      offset: 0,
    });
  });

  it('refuses tag and sort with an incorrect list', () => {
    const {app} = setupFlow();
    expect(
      errorCode(() =>
        app.getItem({
          list: 'menu',
          sort: 'name',
          include_deleted: false,
          limit: 25,
          offset: 0,
        }),
      ),
    ).toBe('invalid_input');
    expect(
      errorCode(() =>
        app.getItem({
          list: 'own',
          tag: 'quick',
          include_deleted: false,
          limit: 25,
          offset: 0,
        }),
      ),
    ).toBe('invalid_input');
    expect(
      errorCode(() =>
        app.getItem({
          id: 'own:testfood01',
          sort: 'name',
          include_deleted: false,
          limit: 25,
          offset: 0,
        }),
      ),
    ).toBe('invalid_input');
    expect(
      errorCode(() =>
        app.getItem({
          id: 'own:testfood01',
          tag: 'quick',
          include_deleted: false,
          limit: 25,
          offset: 0,
        }),
      ),
    ).toBe('invalid_input');
  });

  it('gives empty image lists and zero log counts until the services fill them', () => {
    const {app} = setupFlow();
    const own = app.saveFood({name: 'Test Toast', nutrients: {kcal: 100}});
    expect(own).toMatchObject({
      images: [],
      times_logged: 0,
      last_logged: null,
    });
    const recipe = app.saveRecipe({
      name: 'Test Recipe',
      ingredients: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    }).recipe;
    expect(recipe).toMatchObject({
      images: [],
      times_logged: 0,
      last_logged: null,
    });
    const meal = app.saveMeal({
      name: 'Test Meal',
      items: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    });
    expect(meal).toMatchObject({
      images: [],
      times_logged: 0,
      last_logged: null,
    });
    const entry = logEntry(app).entries[0];
    expect(entry?.images).toEqual([]);
  });
});

describe('save actions and restaurant search', () => {
  it('saves a menu item with today as its check date and finds it for logging', () => {
    const {app} = setupFlow();
    const menu = app.saveMenuItem({
      restaurant: {name: 'Cafe One'},
      name: 'Masala Toast',
      sizes: [{label: 'Regular', grams: 100, nutrients: {kcal: 300}}],
    });
    expect(menu.sizes[0]?.source_kind).toBe('estimate');
    expect(menu.sizes[0]?.checked_on).toBe('2026-12-27');

    const sourceMenu = saveMenu(app);
    const foodKey = sourceMenu.sizes[0]?.food.food_key ?? '';
    const found = app.searchFood({query: 'Masala Toast', limit: 5});
    expect(
      found.candidates.some(candidate => candidate.food.food_key === foodKey),
    ).toBe(true);

    const logged = app.logFood(
      logFoodInputSchema.parse({
        items: [{food_key: foodKey, amount: 1, unit: 'serving'}],
        food_day: DAY,
        meal: 'snack',
      }),
    );
    expect(logged.logged).toBe(true);
    expect(logged.entries[0]).toMatchObject({
      name: 'Masala Toast',
      food_key: foodKey,
      source: 'menu',
      grams: 100,
    });
    expect(logged.entries[0]?.nutrients.kcal).toBe(300);
    expect(logged.entries[0]?.flags).toEqual([]);
  });

  it('keeps a past recipe log entry unchanged after the recipe is edited', () => {
    const {app} = setupFlow();
    const created = app.saveRecipe({
      name: 'My Dal',
      servings: 2,
      ingredients: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    }).recipe;
    const entry = app.logFood(
      logFoodInputSchema.parse({
        items: [{food_key: created.id, amount: 1, unit: 'serving'}],
        food_day: DAY,
        meal: 'lunch',
      }),
    ).entries[0];
    app.saveRecipe({
      id: created.id,
      version: created.version,
      name: 'Changed Dal',
      ingredients: [{food_key: 'demo:2', amount: 150, unit: 'g'}],
    });

    const stored = get(app, {id: entry?.id ?? ''}).entry;
    expect(stored).toMatchObject({
      name: 'My Dal',
      food_key: created.id,
      amount: 1,
      unit: 'serving',
    });
    expect(stored?.nutrients.kcal).toBe(entry?.nutrients.kcal);
  });
});
