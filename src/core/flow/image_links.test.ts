import {describe, expect, it} from 'vitest';
import {saveFoodInputSchema} from '../../schemas/foods.ts';
import {getItemInputSchema} from '../../schemas/items.ts';
import {
  copyEntriesInputSchema,
  getLogInputSchema,
  logFoodInputSchema,
  logWaterInputSchema,
  updateEntryInputSchema,
} from '../../schemas/log.ts';
import {
  saveMealInputSchema,
  saveRecipeInputSchema,
} from '../../schemas/recipes.ts';
import type {CrumbDeps} from './flow_types.ts';
import {crumbError, errorCode, setupFlow} from './test_helpers.ts';

const DAY = '2026-12-27';
const NEXT = '2026-12-28';
const LATER = '2026-12-29';
const LAST = '2026-12-30';

type App = ReturnType<typeof setupFlow>['app'];
type Main = ReturnType<typeof setupFlow>['main'];
interface ItemWithImages {
  readonly id: string;
  readonly images?: readonly {readonly id: string}[];
}

function inputImageId(index: number): string {
  return `image:img${String(index).padStart(6, '0')}`;
}

function addImage(app: App, id: string, caption: string | null = null): void {
  app.addImage({id, width: 100, height: 100, bytes: 1000, caption});
}

function addImages(app: App, count: number): string[] {
  const result: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const id = inputImageId(index);
    addImage(app, id, `Image ${index}`);
    result.push(id);
  }
  return result;
}

function imageAt(images: readonly string[], index: number): string {
  const value = images[index];
  if (value === undefined) throw new Error('Missing test image.');
  return value;
}

function imageIds(
  images: readonly {readonly id: string}[] | undefined,
): string[] {
  return (images ?? []).map(image => image.id);
}

function saveFood(
  app: App,
  data: Record<string, unknown>,
): ReturnType<App['saveFood']> {
  return app.saveFood(saveFoodInputSchema.parse(data));
}

function saveRecipe(
  app: App,
  data: Record<string, unknown>,
): ReturnType<App['saveRecipe']> {
  return app.saveRecipe(saveRecipeInputSchema.parse(data));
}

function saveMeal(
  app: App,
  data: Record<string, unknown>,
): ReturnType<App['saveMeal']> {
  return app.saveMeal(saveMealInputSchema.parse(data));
}

function getItem(
  app: App,
  data: Record<string, unknown>,
): ReturnType<App['getItem']> {
  return app.getItem(getItemInputSchema.parse(data));
}

function logFood(
  app: App,
  data: Record<string, unknown>,
): ReturnType<App['logFood']> {
  return app.logFood(logFoodInputSchema.parse(data));
}

function updateEntry(
  app: App,
  data: Record<string, unknown>,
): ReturnType<App['updateEntry']> {
  return app.updateEntry(updateEntryInputSchema.parse(data));
}

function copyEntries(
  app: App,
  data: Record<string, unknown>,
): ReturnType<App['copyEntries']> {
  return app.copyEntries(copyEntriesInputSchema.parse(data));
}

function getLog(
  app: App,
  data: Record<string, unknown>,
): ReturnType<App['getLog']> {
  return app.getLog(getLogInputSchema.parse(data));
}

function rowCount(main: Main, table: string): number {
  return main.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;
}

function dependenciesOf(app: App): CrumbDeps {
  return (app as unknown as {readonly deps: CrumbDeps}).deps;
}

function countForTargets(app: App): {
  readonly calls: () => number;
  readonly reset: () => void;
} {
  const images = dependenciesOf(app).images;
  const original = images.forTargets.bind(images);
  let count = 0;
  images.forTargets = targetIds => {
    count += 1;
    return original(targetIds);
  };
  return {
    calls: () => count,
    reset: () => {
      count = 0;
    },
  };
}

function recipeInput(
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name,
    servings: 2,
    cooked_grams: 300,
    ingredients: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    ...extra,
  };
}

function mealInput(
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name,
    items: [{food_key: 'demo:1', amount: 150, unit: 'g'}],
    ...extra,
  };
}

describe('own food image links', () => {
  it('stores the full list in order and returns it', () => {
    const {app} = setupFlow();
    const triplet = addImages(app, 3);
    const alpha = imageAt(triplet, 0);
    const beta = imageAt(triplet, 1);
    const gamma = imageAt(triplet, 2);
    const food = saveFood(app, {
      name: 'Test Toast',
      nutrients: {kcal: 100},
      image_ids: [gamma, alpha],
    });
    expect(food.images).toEqual([
      {id: gamma, caption: 'Image 2'},
      {id: alpha, caption: 'Image 0'},
    ]);
    expect(
      imageIds(getItem(app, {id: food.id}).own_foods?.[0]?.images),
    ).toEqual([gamma, alpha]);
    expect(beta).toBeDefined();
  });

  it('keeps links without image_ids and replaces or removes them with a list', () => {
    const {app} = setupFlow();
    const pair = addImages(app, 2);
    const alpha = imageAt(pair, 0);
    const beta = imageAt(pair, 1);
    const food = saveFood(app, {
      name: 'Test Toast',
      nutrients: {kcal: 100},
      image_ids: [alpha, beta],
    });
    const edited = saveFood(app, {id: food.id, brand: 'Test Brand'});
    expect(imageIds(edited.images)).toEqual([alpha, beta]);
    const replaced = saveFood(app, {id: food.id, image_ids: [beta]});
    expect(imageIds(replaced.images)).toEqual([beta]);
    const removed = saveFood(app, {id: food.id, image_ids: []});
    expect(removed.images).toEqual([]);
    expect(
      imageIds(getItem(app, {id: food.id}).own_foods?.[0]?.images),
    ).toEqual([]);
  });

  it('copies own food links from copy_from and lets image_ids override them', () => {
    const {app} = setupFlow();
    const pair = addImages(app, 2);
    const alpha = imageAt(pair, 0);
    const beta = imageAt(pair, 1);
    const source = saveFood(app, {
      name: 'Test Toast',
      nutrients: {kcal: 100},
      image_ids: [alpha, beta],
    });
    const copied = saveFood(app, {copy_from: source.id});
    expect(imageIds(copied.images)).toEqual([alpha, beta]);
    const overridden = saveFood(app, {
      copy_from: source.id,
      image_ids: [beta],
    });
    expect(imageIds(overridden.images)).toEqual([beta]);
    const cleared = saveFood(app, {copy_from: source.id, image_ids: []});
    expect(cleared.images).toEqual([]);
    expect(
      imageIds(getItem(app, {id: source.id}).own_foods?.[0]?.images),
    ).toEqual([alpha, beta]);
  });

  it('rolls back an own food create and edit when an image ID is bad', () => {
    const {app, main} = setupFlow();
    const alpha = imageAt(addImages(app, 1), 0);
    expect(
      errorCode(() =>
        saveFood(app, {
          name: 'Broken Toast',
          image_ids: ['image:missing001'],
        }),
      ),
    ).toBe('not_found');
    expect(rowCount(main, 'own_foods')).toBe(0);

    const food = saveFood(app, {
      name: 'Test Toast',
      nutrients: {kcal: 100},
      image_ids: [alpha],
    });
    expect(
      errorCode(() =>
        saveFood(app, {
          id: food.id,
          brand: 'New Brand',
          image_ids: ['image:missing001'],
        }),
      ),
    ).toBe('not_found');
    const after = getItem(app, {id: food.id}).own_foods?.[0];
    expect(after?.brand).toBeNull();
    expect(imageIds(after?.images)).toEqual([alpha]);
  });

  it('rejects a deleted image on a new own food and keeps no row', () => {
    const {app, main} = setupFlow();
    const alpha = imageAt(addImages(app, 1), 0);
    app.deleteItem({id: alpha});
    expect(
      errorCode(() =>
        saveFood(app, {name: 'Deleted Image Food', image_ids: [alpha]}),
      ),
    ).toBe('deleted');
    expect(rowCount(main, 'own_foods')).toBe(0);
  });
});

describe('recipe image links', () => {
  it('edits only image_ids and keeps the version rules', () => {
    const {app} = setupFlow();
    const triplet = addImages(app, 3);
    const alpha = imageAt(triplet, 0);
    const beta = imageAt(triplet, 1);
    const gamma = imageAt(triplet, 2);
    const created = saveRecipe(
      app,
      recipeInput('Test Dal', {image_ids: [beta, alpha]}),
    ).recipe;
    expect(imageIds(created.images)).toEqual([beta, alpha]);

    const edited = saveRecipe(app, {
      id: created.id,
      version: created.version,
      image_ids: [gamma],
    }).recipe;
    expect(edited.version).toBe(created.version + 1);
    expect(edited.name).toBe('Test Dal');
    expect(imageIds(edited.images)).toEqual([gamma]);

    const kept = saveRecipe(app, {
      id: edited.id,
      version: edited.version,
      name: 'Test Dal Two',
    }).recipe;
    expect(imageIds(kept.images)).toEqual([gamma]);

    expect(errorCode(() => saveRecipe(app, {id: kept.id, image_ids: []}))).toBe(
      'invalid_input',
    );
    expect(
      errorCode(() =>
        saveRecipe(app, {id: kept.id, version: edited.version, image_ids: []}),
      ),
    ).toBe('version_conflict');
    expect(imageIds(getItem(app, {id: kept.id}).recipes?.[0]?.images)).toEqual([
      gamma,
    ]);

    const cleared = saveRecipe(app, {
      id: kept.id,
      version: kept.version,
      image_ids: [],
    }).recipe;
    expect(cleared.images).toEqual([]);
  });

  it('rolls back a recipe create and edit when an image ID is bad', () => {
    const {app, main} = setupFlow();
    const alpha = imageAt(addImages(app, 1), 0);
    expect(
      errorCode(() =>
        saveRecipe(
          app,
          recipeInput('Broken Dal', {image_ids: ['image:missing001']}),
        ),
      ),
    ).toBe('not_found');
    expect(rowCount(main, 'recipes')).toBe(0);

    const created = saveRecipe(
      app,
      recipeInput('Test Dal', {image_ids: [alpha]}),
    ).recipe;
    expect(
      errorCode(() =>
        saveRecipe(app, {
          id: created.id,
          version: created.version,
          image_ids: ['image:missing001'],
        }),
      ),
    ).toBe('not_found');
    const after = getItem(app, {id: created.id}).recipes?.[0];
    expect(after?.version).toBe(created.version);
    expect(imageIds(after?.images)).toEqual([alpha]);
  });

  it('copies recipe links, overrides them with image_ids, and keeps deleted source links', () => {
    const {app} = setupFlow();
    const triplet = addImages(app, 3);
    const alpha = imageAt(triplet, 0);
    const beta = imageAt(triplet, 1);
    const gamma = imageAt(triplet, 2);
    const source = saveRecipe(
      app,
      recipeInput('Test Dal', {image_ids: [alpha, beta]}),
    ).recipe;
    const copied = saveRecipe(app, {copy_from: source.id}).recipe;
    expect(imageIds(copied.images)).toEqual([alpha, beta]);
    const overridden = saveRecipe(app, {
      copy_from: source.id,
      image_ids: [gamma],
    }).recipe;
    expect(imageIds(overridden.images)).toEqual([gamma]);
    expect(
      imageIds(getItem(app, {id: source.id}).recipes?.[0]?.images),
    ).toEqual([alpha, beta]);

    app.deleteItem({id: beta});
    const withDeletedSource = saveRecipe(app, {copy_from: source.id}).recipe;
    expect(imageIds(withDeletedSource.images)).toEqual([alpha]);
    app.restoreItem({id: beta});
    expect(
      imageIds(getItem(app, {id: withDeletedSource.id}).recipes?.[0]?.images),
    ).toEqual([alpha, beta]);
  });
});

describe('saved meal image links', () => {
  it('edits only image_ids and keeps the version rules', () => {
    const {app} = setupFlow();
    const pair = addImages(app, 2);
    const alpha = imageAt(pair, 0);
    const beta = imageAt(pair, 1);
    const created = saveMeal(
      app,
      mealInput('Test Meal', {image_ids: [beta, alpha]}),
    );
    expect(imageIds(created.images)).toEqual([beta, alpha]);

    const edited = saveMeal(app, {
      id: created.id,
      version: created.version,
      image_ids: [alpha],
    });
    expect(edited.version).toBe(created.version + 1);
    expect(edited.name).toBe('Test Meal');
    expect(imageIds(edited.images)).toEqual([alpha]);

    const kept = saveMeal(app, {
      id: edited.id,
      version: edited.version,
      notes: 'A note',
    });
    expect(imageIds(kept.images)).toEqual([alpha]);
    expect(errorCode(() => saveMeal(app, {id: kept.id, image_ids: []}))).toBe(
      'invalid_input',
    );
    expect(
      errorCode(() =>
        saveMeal(app, {id: kept.id, version: edited.version, image_ids: []}),
      ),
    ).toBe('version_conflict');
    const cleared = saveMeal(app, {
      id: kept.id,
      version: kept.version,
      image_ids: [],
    });
    expect(cleared.images).toEqual([]);
  });

  it('rolls back a saved meal create and edit when an image ID is bad', () => {
    const {app, main} = setupFlow();
    const alpha = imageAt(addImages(app, 1), 0);
    expect(
      errorCode(() =>
        saveMeal(
          app,
          mealInput('Broken Meal', {image_ids: ['image:missing001']}),
        ),
      ),
    ).toBe('not_found');
    expect(rowCount(main, 'saved_meals')).toBe(0);

    const created = saveMeal(app, mealInput('Test Meal', {image_ids: [alpha]}));
    expect(
      errorCode(() =>
        saveMeal(app, {
          id: created.id,
          version: created.version,
          image_ids: ['image:missing001'],
        }),
      ),
    ).toBe('not_found');
    const after = getItem(app, {id: created.id}).saved_meals?.[0];
    expect(after?.version).toBe(created.version);
    expect(imageIds(after?.images)).toEqual([alpha]);
  });

  it('copies saved meal links from copy_from and lets image_ids override them', () => {
    const {app} = setupFlow();
    const pair = addImages(app, 2);
    const alpha = imageAt(pair, 0);
    const beta = imageAt(pair, 1);
    const source = saveMeal(
      app,
      mealInput('Test Meal', {image_ids: [alpha, beta]}),
    );
    const copied = saveMeal(app, {copy_from: source.id});
    expect(imageIds(copied.images)).toEqual([alpha, beta]);
    const overridden = saveMeal(app, {
      copy_from: source.id,
      image_ids: [beta],
    });
    expect(imageIds(overridden.images)).toEqual([beta]);
  });
});

describe('get item image checks', () => {
  it('reads images for one item, a list and an entry', () => {
    const {app} = setupFlow();
    const triplet = addImages(app, 3);
    const alpha = imageAt(triplet, 0);
    const beta = imageAt(triplet, 1);
    const gamma = imageAt(triplet, 2);
    const food = saveFood(app, {
      name: 'Test Toast',
      nutrients: {kcal: 100},
      image_ids: [alpha],
    });
    const recipe = saveRecipe(
      app,
      recipeInput('Test Dal', {image_ids: [beta]}),
    ).recipe;
    const meal = saveMeal(app, mealInput('Test Meal', {image_ids: [gamma]}));
    const logged = logFood(app, {
      items: [
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          image_ids: [alpha, beta],
        },
      ],
      food_day: DAY,
      meal: 'lunch',
    });
    const entryId = logged.entries[0]?.id ?? '';

    expect(
      imageIds(getItem(app, {id: food.id}).own_foods?.[0]?.images),
    ).toEqual([alpha]);
    expect(
      imageIds(getItem(app, {id: recipe.id}).recipes?.[0]?.images),
    ).toEqual([beta]);
    expect(
      imageIds(getItem(app, {id: meal.id}).saved_meals?.[0]?.images),
    ).toEqual([gamma]);
    expect(imageIds(getItem(app, {id: entryId}).entry?.images)).toEqual([
      alpha,
      beta,
    ]);

    const ownList = getItem(app, {list: 'own'});
    expect(ownList.own_foods?.map(item => imageIds(item.images))).toEqual([
      [alpha],
    ]);
    const recipeList = getItem(app, {list: 'recipe'});
    expect(recipeList.recipes?.map(item => imageIds(item.images))).toEqual([
      [beta],
    ]);
    const mealList = getItem(app, {list: 'meal'});
    expect(mealList.saved_meals?.map(item => imageIds(item.images))).toEqual([
      [gamma],
    ]);
  });

  it('uses one forTargets call for each answer', () => {
    const {app} = setupFlow();
    const triplet = addImages(app, 3);
    const alpha = imageAt(triplet, 0);
    const beta = imageAt(triplet, 1);
    const gamma = imageAt(triplet, 2);
    saveFood(app, {
      name: 'Food One',
      nutrients: {kcal: 100},
      image_ids: [alpha],
    });
    saveFood(app, {
      name: 'Food Two',
      nutrients: {kcal: 100},
      image_ids: [beta],
    });
    saveRecipe(app, recipeInput('Recipe One', {image_ids: [gamma]}));
    saveMeal(app, mealInput('Meal One', {image_ids: [alpha]}));
    const logged = logFood(app, {
      items: [
        {food_key: 'demo:1', amount: 1, unit: 'katori', image_ids: [alpha]},
        {food_key: 'demo:2', amount: 1, unit: 'katori', image_ids: [beta]},
      ],
      food_day: DAY,
      meal: 'lunch',
    });
    const entryId = logged.entries[0]?.id ?? '';

    const counter = countForTargets(app);

    getItem(app, {id: entryId});
    expect(counter.calls()).toBe(1);
    counter.reset();

    getItem(app, {list: 'own'});
    expect(counter.calls()).toBe(1);
    counter.reset();

    saveFood(app, {
      name: 'Food Three',
      nutrients: {kcal: 100},
      image_ids: [gamma],
    });
    expect(counter.calls()).toBe(1);
    counter.reset();

    logFood(app, {
      items: [
        {food_key: 'demo:1', amount: 1, unit: 'katori', image_ids: [alpha]},
        {food_key: 'demo:2', amount: 1, unit: 'katori', image_ids: [beta]},
      ],
      food_day: DAY,
      meal: 'dinner',
    });
    expect(counter.calls()).toBe(1);
    counter.reset();

    updateEntry(app, {id: entryId, image_ids: [alpha, beta]});
    expect(counter.calls()).toBe(1);
    counter.reset();

    copyEntries(app, {entry_id: entryId, to_day: NEXT});
    expect(counter.calls()).toBe(1);
    counter.reset();

    getLog(app, {from: DAY, to: NEXT, include_deleted: false, limit: 100});
    expect(counter.calls()).toBe(1);
  });
});

describe('update entry image links', () => {
  it('replaces, keeps and removes food entry images and reads them from get_log', () => {
    const {app} = setupFlow();
    const pair = addImages(app, 2);
    const alpha = imageAt(pair, 0);
    const beta = imageAt(pair, 1);
    const logged = logFood(app, {
      items: [{food_key: 'demo:2', amount: 1, unit: 'katori'}],
      food_day: DAY,
      meal: 'lunch',
    });
    const id = logged.entries[0]?.id ?? '';

    const updated = updateEntry(app, {id, image_ids: [beta, alpha]});
    expect(imageIds(updated.entry?.images)).toEqual([beta, alpha]);
    expect(imageIds(getLog(app, {from: DAY}).entries[0]?.images)).toEqual([
      beta,
      alpha,
    ]);

    const amountOnly = updateEntry(app, {id, amount: 2});
    expect(imageIds(amountOnly.entry?.images)).toEqual([beta, alpha]);

    const cleared = updateEntry(app, {id, image_ids: []});
    expect(cleared.entry?.images).toEqual([]);
    expect(imageIds(getLog(app, {from: DAY}).entries[0]?.images)).toEqual([]);
  });

  it('rejects image_ids for a water entry', () => {
    const {app} = setupFlow();
    const alpha = imageAt(addImages(app, 1), 0);
    const water = app.logWater(
      logWaterInputSchema.parse({amount: 1, unit: 'glass', food_day: DAY}),
    );
    expect(
      errorCode(() =>
        updateEntry(app, {id: water.entry.id, image_ids: [alpha]}),
      ),
    ).toBe('invalid_input');
    expect(getLog(app, {from: DAY}).water[0]?.ml).toBe(250);
  });

  it('rolls back an update and its repeat key when an image ID is bad', () => {
    const {app, main} = setupFlow();
    const alpha = imageAt(addImages(app, 1), 0);
    const logged = logFood(app, {
      items: [{food_key: 'demo:2', amount: 1, unit: 'katori'}],
      food_day: DAY,
      meal: 'lunch',
    });
    const id = logged.entries[0]?.id ?? '';
    const original = getItem(app, {id}).entry;
    expect(
      errorCode(() =>
        updateEntry(app, {
          id,
          amount: 2,
          image_ids: ['image:missing001'],
          repeat_key: 'bad-image-update',
        }),
      ),
    ).toBe('not_found');
    const after = getItem(app, {id}).entry;
    expect(after?.amount).toBe(original?.amount);
    expect(after?.images).toEqual([]);
    expect(rowCount(main, 'repeat_keys')).toBe(0);

    const request = updateEntryInputSchema.parse({
      id,
      image_ids: [alpha],
      repeat_key: 'good-image-update',
    });
    const first = app.updateEntry(request);
    expect(imageIds(first.entry?.images)).toEqual([alpha]);
    const second = app.updateEntry(request);
    expect(second).toEqual(first);
  });

  it('keeps a link to a deleted image and shows it again after restore', () => {
    const {app} = setupFlow();
    const pair = addImages(app, 2);
    const alpha = imageAt(pair, 0);
    const beta = imageAt(pair, 1);
    const logged = logFood(app, {
      items: [{food_key: 'demo:2', amount: 1, unit: 'katori'}],
      food_day: DAY,
      meal: 'lunch',
    });
    const id = logged.entries[0]?.id ?? '';
    updateEntry(app, {id, image_ids: [alpha, beta]});
    app.deleteItem({id: beta});
    const updated = updateEntry(app, {id, amount: 2});
    expect(imageIds(updated.entry?.images)).toEqual([alpha]);
    app.restoreItem({id: beta});
    expect(imageIds(getItem(app, {id}).entry?.images)).toEqual([alpha, beta]);
  });
});

describe('logFood image links', () => {
  it('puts item images first, then call images, without repeats on every entry', () => {
    const {app} = setupFlow();
    const images = addImages(app, 4);
    const callOne = imageAt(images, 0);
    const callTwo = imageAt(images, 1);
    const itemOne = imageAt(images, 2);
    const itemTwo = imageAt(images, 3);
    const meal = saveMeal(app, {
      name: 'Test Meal',
      items: [
        {food_key: 'demo:1', amount: 150, unit: 'g'},
        {food_key: 'demo:2', amount: 150, unit: 'g'},
      ],
    });
    const logged = logFood(app, {
      items: [
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          image_ids: [itemOne, callOne],
        },
        {food_key: meal.id, image_ids: [itemTwo]},
      ],
      food_day: DAY,
      meal: 'lunch',
      image_ids: [callOne, callTwo],
    });
    expect(logged.entries).toHaveLength(3);
    const expectedFirst = [itemOne, callOne, callTwo];
    const expectedMeal = [itemTwo, callOne, callTwo];
    expect(imageIds(logged.entries[0]?.images)).toEqual(expectedFirst);
    expect(imageIds(logged.entries[1]?.images)).toEqual(expectedMeal);
    expect(imageIds(logged.entries[2]?.images)).toEqual(expectedMeal);

    const stored = getLog(app, {from: DAY}).entries;
    expect(stored.map(entry => imageIds(entry.images))).toEqual([
      expectedFirst,
      expectedMeal,
      expectedMeal,
    ]);
  });

  it('uses item images alone or call images alone', () => {
    const {app} = setupFlow();
    const pair = addImages(app, 2);
    const alpha = imageAt(pair, 0);
    const beta = imageAt(pair, 1);
    const callOnly = logFood(app, {
      items: [{food_key: 'demo:1', amount: 1, unit: 'katori'}],
      food_day: DAY,
      meal: 'lunch',
      image_ids: [alpha],
    });
    expect(imageIds(callOnly.entries[0]?.images)).toEqual([alpha]);

    const itemOnly = logFood(app, {
      items: [
        {
          food_key: 'demo:2',
          amount: 1,
          unit: 'katori',
          image_ids: [beta],
        },
      ],
      food_day: DAY,
      meal: 'lunch',
    });
    expect(imageIds(itemOnly.entries[0]?.images)).toEqual([beta]);
  });

  it('accepts ten merged images and rejects eleven', () => {
    const {app} = setupFlow();
    const all: string[] = [];
    for (let index = 0; index < 11; index += 1) {
      all.push(inputImageId(index));
    }
    for (const id of all.slice(0, 10)) addImage(app, id);
    const itemIds = [all[0], ...all.slice(5, 10)];
    const callIds = all.slice(0, 5);
    const accepted = logFood(app, {
      items: [
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          image_ids: itemIds.filter((id): id is string => id !== undefined),
        },
      ],
      food_day: DAY,
      meal: 'lunch',
      image_ids: callIds.filter((id): id is string => id !== undefined),
    });
    expect(imageIds(accepted.entries[0]?.images)).toEqual([
      all[0],
      all[5],
      all[6],
      all[7],
      all[8],
      all[9],
      all[1],
      all[2],
      all[3],
      all[4],
    ]);

    const {app: secondApp, main} = setupFlow();
    const tooMany = all.filter((id): id is string => id !== undefined);
    expect(
      errorCode(() =>
        logFood(secondApp, {
          items: [
            {
              food_key: 'demo:1',
              amount: 1,
              unit: 'katori',
              image_ids: tooMany.slice(0, 6),
            },
          ],
          food_day: DAY,
          meal: 'lunch',
          image_ids: tooMany.slice(6, 11),
          repeat_key: 'too-many-images',
        }),
      ),
    ).toBe('invalid_input');
    expect(rowCount(main, 'log_entries')).toBe(0);
    expect(rowCount(main, 'repeat_keys')).toBe(0);
  });

  it('rolls back all entries and links when a later image ID is bad', () => {
    const {app, main} = setupFlow();
    const alpha = imageAt(addImages(app, 1), 0);
    expect(
      errorCode(() =>
        logFood(app, {
          items: [
            {
              food_key: 'demo:1',
              amount: 1,
              unit: 'katori',
              image_ids: [alpha],
            },
            {
              food_key: 'demo:2',
              amount: 1,
              unit: 'katori',
              image_ids: ['image:missing001'],
            },
          ],
          food_day: DAY,
          meal: 'lunch',
          repeat_key: 'bad-log-image',
        }),
      ),
    ).toBe('not_found');
    expect(rowCount(main, 'log_entries')).toBe(0);
    expect(rowCount(main, 'image_links')).toBe(0);
    expect(rowCount(main, 'repeat_keys')).toBe(0);
  });

  it('stores images in a repeated answer and applies call images to an item day', () => {
    const {app} = setupFlow();
    const pair = addImages(app, 2);
    const alpha = imageAt(pair, 0);
    const beta = imageAt(pair, 1);
    const request = logFoodInputSchema.parse({
      items: [
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          food_day: DAY,
          eaten_at: '2026-12-27T08:00:00+05:30',
          meal: 'breakfast',
        },
      ],
      image_ids: [alpha, beta],
      repeat_key: 'log-image-key',
    });
    const first = app.logFood(request);
    expect(imageIds(first.entries[0]?.images)).toEqual([alpha, beta]);
    const second = app.logFood(request);
    expect(second).toEqual(first);
  });

  it('rolls back a logFood call with a deleted image ID', () => {
    const {app, main} = setupFlow();
    const alpha = imageAt(addImages(app, 1), 0);
    app.deleteItem({id: alpha});
    expect(
      errorCode(() =>
        logFood(app, {
          items: [{food_key: 'demo:1', amount: 1, unit: 'katori'}],
          food_day: DAY,
          meal: 'lunch',
          image_ids: [alpha],
        }),
      ),
    ).toBe('deleted');
    expect(rowCount(main, 'log_entries')).toBe(0);
  });

  it('does not give own food, recipe or saved meal images to entries', () => {
    const {app} = setupFlow();
    const triplet = addImages(app, 3);
    const alpha = imageAt(triplet, 0);
    const beta = imageAt(triplet, 1);
    const gamma = imageAt(triplet, 2);
    const food = saveFood(app, {
      name: 'Test Food',
      nutrients: {kcal: 100},
      image_ids: [alpha],
    });
    const recipe = saveRecipe(
      app,
      recipeInput('Test Dal', {image_ids: [beta]}),
    ).recipe;
    const meal = saveMeal(app, mealInput('Test Meal', {image_ids: [gamma]}));
    const logged = logFood(app, {
      items: [
        {food_key: food.id, amount: 100, unit: 'g'},
        {food_key: recipe.id, amount: 1, unit: 'serving'},
        {food_key: meal.id, amount: 1, unit: 'serving'},
      ],
      food_day: DAY,
      meal: 'lunch',
    });
    expect(logged.entries).toHaveLength(3);
    expect(logged.entries.every(entry => entry.images.length === 0)).toBe(true);

    const withItemImages = logFood(app, {
      items: [
        {
          food_key: recipe.id,
          amount: 1,
          unit: 'serving',
          image_ids: [alpha],
        },
      ],
      food_day: DAY,
      meal: 'dinner',
    });
    expect(imageIds(withItemImages.entries[0]?.images)).toEqual([alpha]);

    const withCallImages = logFood(app, {
      items: [{food_key: meal.id, amount: 1, unit: 'serving'}],
      food_day: DAY,
      meal: 'snack',
      image_ids: [beta],
    });
    expect(withCallImages.entries.length).toBeGreaterThan(0);
    expect(
      withCallImages.entries.every(
        entry => imageIds(entry.images).join() === beta,
      ),
    ).toBe(true);
  });
});

describe('copy entry image links', () => {
  it('matches each copy with its source for one entry, a meal and a whole day', () => {
    const {app} = setupFlow();
    const triplet = addImages(app, 3);
    const alpha = imageAt(triplet, 0);
    const beta = imageAt(triplet, 1);
    const gamma = imageAt(triplet, 2);
    const logged = logFood(app, {
      items: [
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          image_ids: [alpha, beta],
        },
        {
          food_key: 'demo:2',
          amount: 1,
          unit: 'katori',
          image_ids: [beta, gamma],
        },
      ],
      food_day: DAY,
      meal: 'lunch',
    });
    const first = logged.entries[0];
    const second = logged.entries[1];
    if (first === undefined || second === undefined)
      throw new Error('Missing entries.');

    const one = copyEntries(app, {entry_id: second.id, to_day: LAST});
    expect(imageIds(one.entries[0]?.images)).toEqual([beta, gamma]);

    const mealCopy = copyEntries(app, {
      from_day: DAY,
      from_meal: 'lunch',
      to_day: LATER,
    });
    expect(imageIds(mealCopy.entries[0]?.images)).toEqual([alpha, beta]);
    expect(imageIds(mealCopy.entries[1]?.images)).toEqual([beta, gamma]);

    const dayCopy = copyEntries(app, {from_day: DAY, to_day: NEXT});
    expect(imageIds(dayCopy.entries[0]?.images)).toEqual([alpha, beta]);
    expect(imageIds(dayCopy.entries[1]?.images)).toEqual([beta, gamma]);
    expect(
      getLog(app, {from: NEXT}).entries.map(entry => imageIds(entry.images)),
    ).toEqual([
      [alpha, beta],
      [beta, gamma],
    ]);
  });

  it('keeps links to deleted source images for later restore', () => {
    const {app} = setupFlow();
    const pair = addImages(app, 2);
    const alpha = imageAt(pair, 0);
    const beta = imageAt(pair, 1);
    const logged = logFood(app, {
      items: [
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          image_ids: [alpha, beta],
        },
      ],
      food_day: DAY,
      meal: 'lunch',
    });
    const sourceId = logged.entries[0]?.id ?? '';
    app.deleteItem({id: beta});
    const copied = copyEntries(app, {entry_id: sourceId, to_day: NEXT});
    const copiedId = copied.entries[0]?.id ?? '';
    expect(imageIds(copied.entries[0]?.images)).toEqual([alpha]);
    app.restoreItem({id: beta});
    expect(imageIds(getItem(app, {id: copiedId}).entry?.images)).toEqual([
      alpha,
      beta,
    ]);
    expect(imageIds(getItem(app, {id: sourceId}).entry?.images)).toEqual([
      alpha,
      beta,
    ]);
  });

  it('stores copied images in a repeated answer', () => {
    const {app} = setupFlow();
    const pair = addImages(app, 2);
    const alpha = imageAt(pair, 0);
    const beta = imageAt(pair, 1);
    const logged = logFood(app, {
      items: [
        {
          food_key: 'demo:1',
          amount: 1,
          unit: 'katori',
          image_ids: [alpha, beta],
        },
      ],
      food_day: DAY,
      meal: 'lunch',
    });
    const sourceId = logged.entries[0]?.id ?? '';
    const request = copyEntriesInputSchema.parse({
      entry_id: sourceId,
      to_day: NEXT,
      repeat_key: 'copy-image-key',
    });
    const first = app.copyEntries(request);
    expect(imageIds(first.entries[0]?.images)).toEqual([alpha, beta]);
    const second = app.copyEntries(request);
    expect(second).toEqual(first);
  });
});

describe('image link errors', () => {
  it('uses the image service error for a bad image on a save', () => {
    const {app} = setupFlow();
    const error = crumbError(() =>
      saveFood(app, {name: 'Broken', image_ids: ['image:missing001']}),
    );
    expect(error?.code).toBe('not_found');
    expect(error?.message).toContain('image:missing001');
  });

  it('keeps the item type in one source and image list type', () => {
    const {app} = setupFlow();
    const alpha = imageAt(addImages(app, 1), 0);
    const food = saveFood(app, {
      name: 'Test Toast',
      nutrients: {kcal: 100},
      image_ids: [alpha],
    });
    const checked: ItemWithImages = food;
    expect(checked.images?.map(image => image.id)).toEqual([alpha]);
  });
});
