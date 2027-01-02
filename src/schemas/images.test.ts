import {describe, expect, it} from 'vitest';
import {foodItem, nutrients} from '../../tests/fixtures/core.ts';
import {createApiSchemas} from '../api/schemas.ts';
import {foodItemSchema, ownFoodSchema, saveFoodInputSchema} from './foods.ts';
import {importEntrySchema} from './import_log.ts';
import {
  imageIdSchema,
  imageIdsSchema,
  imageRefSchema,
  imageSchema,
  updateImageInputSchema,
} from './images.ts';
import {
  deleteItemInputSchema,
  getItemInputSchema,
  getItemOutputSchema,
  restoreItemInputSchema,
} from './items.ts';
import {
  logEntrySchema,
  logFoodInputSchema,
  updateEntryInputSchema,
} from './log.ts';
import {
  recipeSchema,
  savedMealSchema,
  saveMealInputSchema,
  saveRecipeInputSchema,
} from './recipes.ts';

const NOW = '2026-12-27T08:00:00.000Z';
const IMAGE = {
  id: 'image:abc',
  width: 100,
  height: 200,
  bytes: 3000,
  caption: 'Cover',
  deleted: false,
  created_at: NOW,
  updated_at: NOW,
};
const IMAGE_REF = {id: 'image:abc', caption: 'Cover'};

function ingredient() {
  return {
    id: 'line:abc',
    food_key: 'demo:1',
    name: 'Test Dal',
    amount: 1,
    unit: 'katori',
    grams: 150,
    state: null,
    note: null,
    group: null,
    estimate: false,
    nutrients: nutrients({kcal: 100}),
  };
}

describe('image schemas', () => {
  it('accepts image IDs, records and references', () => {
    expect(imageIdSchema.parse('image:abc')).toBe('image:abc');
    expect(imageIdSchema.safeParse('own:abc').success).toBe(false);
    expect(imageSchema.parse(IMAGE)).toEqual(IMAGE);
    expect(imageRefSchema.parse(IMAGE_REF)).toEqual(IMAGE_REF);
    expect(imageSchema.safeParse({...IMAGE, width: 0}).success).toBe(false);
  });

  it('keeps the image list description and its limits', () => {
    expect(imageIdsSchema.description).toBe(
      'Full list in order. The first is the cover. Without it nothing changes.',
    );
    expect(imageIdsSchema.safeParse(['image:abc']).success).toBe(true);
    expect(
      imageIdsSchema.safeParse(
        Array.from({length: 11}, (unused, index) => {
          void unused;
          return `image:${index}`;
        }),
      ).success,
    ).toBe(false);
    expect(imageIdsSchema.safeParse(['image:abc', 'image:abc']).success).toBe(
      false,
    );
  });

  it('limits the caption and accepts null', () => {
    expect(
      updateImageInputSchema.safeParse({id: 'image:abc', caption: null})
        .success,
    ).toBe(true);
    expect(
      updateImageInputSchema.safeParse({
        id: 'image:abc',
        caption: 'x'.repeat(501),
      }).success,
    ).toBe(false);
  });
});

describe('image IDs in other schemas', () => {
  it('accepts image IDs in log, update, delete and restore inputs', () => {
    expect(getItemInputSchema.safeParse({id: 'image:abc'}).success).toBe(true);
    expect(deleteItemInputSchema.safeParse({id: 'image:abc'}).success).toBe(
      true,
    );
    expect(restoreItemInputSchema.safeParse({id: 'image:abc'}).success).toBe(
      true,
    );
    expect(getItemOutputSchema.parse({image: IMAGE, total: 1}).image?.id).toBe(
      'image:abc',
    );
  });

  it('accepts image_ids on the save and log inputs', () => {
    const ids = ['image:abc'];
    expect(saveFoodInputSchema.safeParse({image_ids: ids}).success).toBe(true);
    expect(saveRecipeInputSchema.safeParse({image_ids: ids}).success).toBe(
      true,
    );
    expect(saveMealInputSchema.safeParse({image_ids: ids}).success).toBe(true);
    expect(
      logFoodInputSchema.safeParse({
        image_ids: ids,
        items: [{words: 'dal', image_ids: ids}],
      }).success,
    ).toBe(true);
    expect(
      updateEntryInputSchema.safeParse({
        id: 'entry:abc',
        image_ids: ids,
      }).success,
    ).toBe(true);
  });

  it('leaves image_ids out of import entries', () => {
    expect('image_ids' in importEntrySchema.shape).toBe(false);
    const api = createApiSchemas();
    expect(
      api.body.importLog.safeParse({
        entries: [{client_id: 'client-1', image_ids: ['image:abc']}],
      }).success,
    ).toBe(false);
  });

  it('checks sort and tag against the list kind', () => {
    expect(
      getItemInputSchema.safeParse({list: 'own', sort: 'name'}).success,
    ).toBe(true);
    expect(
      getItemInputSchema.safeParse({list: 'recipe', sort: 'last_eaten'})
        .success,
    ).toBe(true);
    expect(
      getItemInputSchema.safeParse({list: 'recipe', tag: 'quick'}).success,
    ).toBe(true);
    expect(
      getItemInputSchema.safeParse({list: 'menu', sort: 'name'}).success,
    ).toBe(false);
    expect(
      getItemInputSchema.safeParse({list: 'own', tag: 'quick'}).success,
    ).toBe(false);
    expect(
      getItemInputSchema.safeParse({id: 'image:abc', sort: 'name'}).success,
    ).toBe(false);
    expect(
      getItemInputSchema.safeParse({id: 'image:abc', tag: 'quick'}).success,
    ).toBe(false);
  });
});

describe('image fields in outputs', () => {
  it('adds images, times_logged and last_logged to stored items', () => {
    const own = {
      ...foodItem(),
      id: 'own:abc',
      version: 1,
      replaces: null,
      source_url: null,
      images: [IMAGE_REF],
      times_logged: 2,
      last_logged: '2026-12-27',
      deleted: false,
      created_at: NOW,
      updated_at: NOW,
    };
    expect(ownFoodSchema.parse(own)).toMatchObject({
      images: [IMAGE_REF],
      times_logged: 2,
      last_logged: '2026-12-27',
    });

    const recipe = {
      id: 'recipe:abc',
      version: 1,
      name: 'Test Recipe',
      aliases: [],
      ingredients: [ingredient()],
      steps: [],
      prep_min: null,
      cook_min: null,
      total_min: null,
      servings: null,
      cooked_grams: null,
      tags: [],
      notes: null,
      source_url: null,
      links: [],
      import_key: null,
      total: {nutrients: nutrients(), missing: []},
      per_serving: null,
      per_100g: null,
      images: [IMAGE_REF],
      times_logged: 0,
      last_logged: null,
      deleted: false,
      created_at: NOW,
      updated_at: NOW,
    };
    expect(recipeSchema.parse(recipe).images).toEqual([IMAGE_REF]);

    const meal = {
      id: 'meal:abc',
      version: 1,
      name: 'Test Meal',
      aliases: [],
      items: [ingredient()],
      notes: null,
      total: {nutrients: nutrients(), missing: []},
      images: [IMAGE_REF],
      times_logged: 0,
      last_logged: null,
      deleted: false,
      created_at: NOW,
      updated_at: NOW,
    };
    expect(savedMealSchema.parse(meal).images).toEqual([IMAGE_REF]);
  });

  it('adds images to a log entry, but not to a food item or water', () => {
    const entry = {
      id: 'entry:abc',
      food_day: '2026-12-27',
      eaten_at: null,
      meal: 'lunch',
      name: 'Test Dal',
      amount: null,
      unit: null,
      grams: null,
      nutrients: nutrients(),
      food_key: null,
      source: 'manual',
      exact_words: null,
      flags: [],
      images: [IMAGE_REF],
      logged_from: null,
      log_group: null,
      made_by: null,
      time_assumed: false,
      version: 1,
      deleted: false,
      created_at: NOW,
      updated_at: NOW,
    };
    expect(logEntrySchema.parse(entry).images).toEqual([IMAGE_REF]);
    expect('images' in foodItemSchema.shape).toBe(false);
  });
});
