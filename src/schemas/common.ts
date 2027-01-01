/**
 * @fileoverview Building blocks shared by all Zod schemas.
 *
 * Objects that cross a boundary (REST, MCP, core functions) use snake_case
 * keys, the same as the database columns, so no layer has to rename fields.
 */
import {z} from 'zod';

/** Meals of a day, in the order they are shown. */
export const MEALS = ['breakfast', 'lunch', 'snack', 'dinner'] as const;

/** The nutrients with their own column. Everything else is in `micros`. */
export const NUTRIENT_KEYS = [
  'kcal',
  'protein_g',
  'carbs_g',
  'fat_g',
  'fibre_g',
  'sugar_g',
  'sodium_mg',
] as const;

/** Kinds of thing a food key can name. */
export const FOOD_KINDS = ['catalog', 'own', 'recipe', 'meal', 'menu'] as const;

/** Schema of: meal. */
export const mealSchema = z.enum(MEALS);
/** Schema of: food day. */
export const foodDaySchema = z.iso
  .date()
  .describe('Food day, YYYY-MM-DD. Not always the calendar date.');
/** Schema of: eaten at. */
export const eatenAtSchema = z.iso
  .datetime({offset: true})
  .describe('Time with offset, for example 2026-12-27T13:05:00+05:30.');
const CATALOG_KEY =
  /^(?!(?:entry|water|image|own|recipe|meal|menu):)[a-z][a-z0-9]*:[a-z0-9]+$/;

/** Schema of the key of a catalog food. Each database has its own prefix. */
export const catalogKeySchema = z.string().regex(CATALOG_KEY);

/** True for the key of a catalog food, for example `usda:173944`. */
export function isCatalogKey(key: string): boolean {
  return CATALOG_KEY.test(key);
}

/** Schema of: food key. */
export const foodKeySchema = z
  .string()
  .regex(
    /^((?!(?:entry|water|image|menu):)[a-z][a-z0-9]*:[a-z0-9]+|menu:[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+)$/,
  )
  .describe(
    '<database>:<id> (for example usda:173944), own:<id>, recipe:<id>, meal:<id> or menu:<restaurant>/<item>/<size>.',
  );
/** Schema of: slug. */
export const slugSchema = z.string().regex(/^[a-z0-9-]+$/);
/** Schema of: name. */
export const nameSchema = z.string().trim().min(1).max(200);
/** Schema of: amount. */
export const amountSchema = z.number().positive().max(100_000);
/** Schema of: unit. */
export const unitSchema = z.string().trim().min(1).max(40);
/** Schema of: repeat key. */
export const repeatKeySchema = z
  .string()
  .min(1)
  .max(200)
  .describe(
    'A new unique key for each new action. Send the same key only to repeat that action.',
  );
/** Schema of: the version that a client read. */
export const versionInputSchema = z
  .int()
  .nonnegative()
  .describe('The version that you read. An old one is an error.');

const nutrientValue = z.number().nonnegative().nullable();

/** Nutrients. `null` means "not known" and is never the same as 0. */
export const nutrientsSchema = z.object({
  kcal: nutrientValue,
  protein_g: nutrientValue,
  carbs_g: nutrientValue,
  fat_g: nutrientValue,
  fibre_g: nutrientValue,
  sugar_g: nutrientValue,
  sodium_mg: nutrientValue,
  micros: z
    .record(z.string(), z.number().nonnegative())
    .describe('Other nutrients, for example iron_mg. Absent = not known.'),
  partial: z
    .array(z.string())
    .optional()
    .describe(
      'Names of values that are only a minimum, because a part is not known.',
    ),
});

/** Nutrients in a request: a field that is left out is not known. */
export const nutrientsInputSchema = nutrientsSchema
  .omit({partial: true})
  .partial();

/** The weight of one unit of a food. */
export const servingWeightSchema = z.object({
  unit: unitSchema,
  grams: z.number().positive(),
});

/** Type of: meal. */
export type Meal = z.infer<typeof mealSchema>;
/** Type of: nutrient key. */
export type NutrientKey = (typeof NUTRIENT_KEYS)[number];
/** Type of: food kind. */
export type FoodKind = (typeof FOOD_KINDS)[number];
/** Type of: nutrients. */
export type Nutrients = z.infer<typeof nutrientsSchema>;
/** Type of: nutrients input. */
export type NutrientsInput = z.infer<typeof nutrientsInputSchema>;
/** Type of: serving weight. */
export type ServingWeight = z.infer<typeof servingWeightSchema>;
