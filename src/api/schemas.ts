/** @fileoverview Request schemas for the REST layer. */
import {z} from 'zod';
import type {ZodType} from 'zod';
import {
  nutrientsInputSchema,
  servingWeightSchema,
  versionInputSchema,
} from '../schemas/common.ts';
import {saveFoodInputSchema, searchFoodInputSchema} from '../schemas/foods.ts';
import {
  importEntrySchema,
  importLogInputSchema,
} from '../schemas/import_log.ts';
import {getItemInputSchema} from '../schemas/items.ts';
import {
  copyEntriesInputSchema,
  getLogInputSchema,
  logChangesSchema,
  logFoodInputSchema,
  logIdSchema,
  logItemSchema,
  logWaterInputSchema,
  setDayInputSchema,
  setGoalInputSchema,
  updateEntryInputSchema,
} from '../schemas/log.ts';
import {getMetricsInputSchema} from '../schemas/metrics.ts';
import {
  ingredientInputSchema,
  recipeLinkInputSchema,
  saveMealInputSchema,
  saveRecipeInputSchema,
  scaleSchema,
} from '../schemas/recipes.ts';
import {
  menuSizeInputSchema,
  menuSourceSchema,
  saveMenuItemInputSchema,
} from '../schemas/restaurants.ts';
import {mealStartSchema, saveSettingsInputSchema} from '../schemas/settings.ts';

function queryNumber<T extends ZodType>(schema: T) {
  return z.preprocess(value => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? value : Number(trimmed);
  }, schema);
}

function queryBoolean<T extends ZodType>(schema: T) {
  return z.preprocess(
    value => (value === 'true' ? true : value === 'false' ? false : value),
    schema,
  );
}

/** The query of a delete or restore call. */
export const versionQuerySchema = z
  .object({version: queryNumber(versionInputSchema.optional())})
  .strict();

/** Creates the strict body and coerced query schemas used by REST. */
export function createApiSchemas() {
  const nutrients = nutrientsInputSchema.strict();
  const servingWeight = servingWeightSchema.strict();
  const menuNutrients = nutrientsInputSchema.omit({micros: true}).strict();

  const ingredient = ingredientInputSchema
    .safeExtend({nutrients: nutrients.optional()})
    .strict();
  const changedIngredient = ingredient.safeExtend({id: z.string()}).strict();
  const logChanges = logChangesSchema
    .safeExtend({
      set: z.array(changedIngredient).optional(),
      add: z.array(ingredient).optional(),
    })
    .strict();
  const logItem = logItemSchema
    .safeExtend({
      nutrients: nutrients.optional(),
      changes: logChanges.optional(),
    })
    .strict();
  const logFood = logFoodInputSchema
    .safeExtend({items: z.array(logItem).min(1).max(15)})
    .strict();
  const logWater = logWaterInputSchema.strict();
  const importWater = importEntrySchema.shape.water.unwrap().strict();
  const importEntry = importEntrySchema
    .safeExtend({
      nutrients: nutrients.optional(),
      changes: logChanges.optional(),
      water: importWater.optional(),
    })
    .strict();
  const importLog = importLogInputSchema
    .safeExtend({entries: z.array(importEntry).min(1).max(500)})
    .strict();
  const updateEntry = z
    .object({
      ...updateEntryInputSchema.shape,
      id: logIdSchema.optional(),
      nutrients: nutrients.optional(),
    })
    .strict();
  const copyEntries = copyEntriesInputSchema.strict();
  const saveFood = saveFoodInputSchema
    .safeExtend({
      nutrients: nutrients.optional(),
      serving_weights: z.array(servingWeight).max(50).optional(),
    })
    .strict();
  const scale = scaleSchema.strict();
  const saveRecipe = saveRecipeInputSchema
    .safeExtend({
      ingredients: z.array(ingredient).min(1).max(100).optional(),
      scale: scale.optional(),
      links: z
        .array(recipeLinkInputSchema.strict())
        .max(20)
        .optional()
        .describe('More links. In an edit, send the full list.'),
    })
    .strict();
  const saveMeal = saveMealInputSchema
    .safeExtend({items: z.array(ingredient).min(1).max(50).optional()})
    .strict();
  const menuSource = menuSourceSchema.strict();
  const menuSize = menuSizeInputSchema
    .safeExtend({
      nutrients: menuNutrients.optional(),
      source: menuSource.optional(),
    })
    .strict();
  const restaurant = saveMenuItemInputSchema.shape.restaurant.strict();
  const saveMenuItem = saveMenuItemInputSchema
    .safeExtend({
      restaurant,
      sizes: z.array(menuSize).min(1).max(30),
    })
    .strict();
  const strictGoal = setGoalInputSchema.shape.goals.unwrap().element.strict();
  const setGoal = setGoalInputSchema
    .safeExtend({goals: z.array(strictGoal).max(10).optional()})
    .strict();
  const setDay = setDayInputSchema.omit({food_day: true}).strict();
  const mealStart = mealStartSchema.strict();
  const saveSettings = saveSettingsInputSchema
    .safeExtend({
      meal_times: z
        .array(mealStart)
        .max(24)
        .optional()
        .describe(
          'The start of each meal. The last meal continues past midnight until the first start.',
        ),
    })
    .strict();

  const kinds = searchFoodInputSchema.shape.kinds.unwrap();
  const searchKinds = z
    .string()
    .describe('Comma list of kinds: catalog, own, recipe, meal, menu.')
    .transform(value => value.split(','))
    .pipe(kinds)
    .optional();

  const metricNames = z
    .string({
      error:
        'Send nutrients one time, as a comma list, for example kcal,iron_mg.',
    })
    .describe('Comma list of nutrients, for example kcal,protein_g,water_ml.')
    .transform(value => value.split(',').map(name => name.trim()))
    .pipe(getMetricsInputSchema.shape.nutrients.unwrap())
    .optional();

  return {
    body: {
      logFood,
      logWater,
      importLog,
      updateEntry,
      copyEntries,
      saveFood,
      saveRecipe,
      saveMeal,
      saveMenuItem,
      setGoal,
      setDay,
      saveSettings,
    },
    query: {
      searchFood: z
        .object({
          query: searchFoodInputSchema.shape.query,
          amount: queryNumber(searchFoodInputSchema.shape.amount),
          unit: searchFoodInputSchema.shape.unit,
          kinds: searchKinds,
          limit: queryNumber(searchFoodInputSchema.shape.limit),
        })
        .strict(),
      itemById: z
        .object({
          servings: queryNumber(scaleSchema.shape.servings).describe(
            'Show a recipe scaled to this many servings. Nothing is saved.',
          ),
          factor: queryNumber(scaleSchema.shape.factor).describe(
            'Show a recipe scaled by this factor. Nothing is saved.',
          ),
          include_deleted: queryBoolean(
            getItemInputSchema.shape.include_deleted,
          ),
          limit: queryNumber(getItemInputSchema.shape.limit),
          offset: queryNumber(getItemInputSchema.shape.offset),
        })
        .strict()
        .refine(q => q.servings === undefined || q.factor === undefined, {
          message: 'Give servings or factor, not both.',
        }),
      items: z
        .object({
          list: getItemInputSchema.shape.list.unwrap(),
          text: getItemInputSchema.shape.text,
          sort: getItemInputSchema.shape.sort,
          tag: getItemInputSchema.shape.tag,
          include_deleted: queryBoolean(
            getItemInputSchema.shape.include_deleted,
          ),
          limit: queryNumber(getItemInputSchema.shape.limit),
          offset: queryNumber(getItemInputSchema.shape.offset),
        })
        .strict(),
      metrics: z
        .object({
          from: getMetricsInputSchema.shape.from,
          to: getMetricsInputSchema.shape.to,
          nutrients: metricNames,
          group_by: getMetricsInputSchema.shape.group_by,
          compare: getMetricsInputSchema.shape.compare,
          limit: queryNumber(getMetricsInputSchema.shape.limit),
        })
        .strict(),
      log: z
        .object({
          from: getLogInputSchema.shape.from,
          to: getLogInputSchema.shape.to,
          view: getLogInputSchema.shape.view,
          meal: getLogInputSchema.shape.meal,
          food_key: getLogInputSchema.shape.food_key,
          text: getLogInputSchema.shape.text,
          include_deleted: queryBoolean(
            getLogInputSchema.shape.include_deleted,
          ),
          limit: queryNumber(getLogInputSchema.shape.limit),
          cursor: getLogInputSchema.shape.cursor,
        })
        .strict(),
    },
  };
}
