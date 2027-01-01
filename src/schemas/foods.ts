/** @fileoverview A food from any source, and the search for it. */
import {z} from 'zod';
import {imageIdsSchema, imageRefSchema} from './images.ts';
import {
  FOOD_KINDS,
  amountSchema,
  catalogKeySchema,
  foodKeySchema,
  nameSchema,
  nutrientsInputSchema,
  nutrientsSchema,
  repeatKeySchema,
  servingWeightSchema,
  unitSchema,
  versionInputSchema,
} from './common.ts';

/** One food of any kind, in the same shape for every source. */
export const foodItemSchema = z.object({
  food_key: foodKeySchema,
  kind: z.enum(FOOD_KINDS),
  name: z.string(),
  aliases: z.array(z.string()),
  brand: z.string().nullable(),
  basis: z
    .enum(['per_100g', 'per_serving'])
    .describe('What `nutrients` is for: 100 g, or one serving as printed.'),
  serving_grams: z
    .number()
    .positive()
    .nullable()
    .describe('Weight of one serving, if known.'),
  nutrients: nutrientsSchema,
  serving_weights: z.array(servingWeightSchema),
  estimate: z.boolean().describe('True when the values are an estimate.'),
  flags: z
    .array(z.string())
    .describe('Doubts about the data, for example kcal_macros_disagree.'),
  source_note: z.string().nullable(),
});

/** The weight chosen for an amount and a unit. */
export const portionSchema = z.object({
  grams: z.number().positive().nullable(),
  servings: z
    .number()
    .positive()
    .nullable()
    .describe('Number of servings, for a food with basis per_serving.'),
  known: z.boolean().describe('False when no rule or weight fits.'),
  assumed: z
    .string()
    .nullable()
    .describe('What was assumed, for example "1 katori = 150 g".'),
});

/** Schema of: food candidate. */
export const foodCandidateSchema = z.object({
  food: foodItemSchema,
  match: z.enum(['learned', 'exact', 'words', 'typo']),
  portion: portionSchema,
  nutrients: nutrientsSchema.describe('For the portion that was asked for.'),
  warnings: z.array(z.string()),
});

/** Schema of: search food input. */
export const searchFoodInputSchema = z.object({
  query: nameSchema.describe(
    'Food words. Send the amount in `amount` and `unit`. If you send none, Crumb reads an amount from the words.',
  ),
  amount: amountSchema.optional(),
  unit: unitSchema.optional(),
  kinds: z.array(z.enum(FOOD_KINDS)).min(1).optional(),
  limit: z.int().min(1).max(25).default(5),
});

/** A food of the log. Its values are those of the newest entry. */
export const pastFoodSchema = z.object({
  name: z.string(),
  food_key: foodKeySchema
    .nullable()
    .describe(
      'For log_food. null = no saved food. Then use copy_entries with entry_id.',
    ),
  entry_id: z.string().describe('The newest entry of this food.'),
  match: z.enum(['words', 'typo']),
  times_logged: z.int(),
  last_logged: z
    .string()
    .describe('Time last eaten, or the food day if the time is not known.'),
  amount: z.number().nullable(),
  unit: z.string().nullable(),
  grams: z.number().nullable(),
  nutrients: nutrientsSchema.describe('For the amount of this entry.'),
});

/** Schema of: search food output. */
export const searchFoodOutputSchema = z.object({
  query: z.string(),
  sure: z.boolean().describe('True only when `candidates[0]` is safe to log.'),
  not_sure_because: z.array(z.string()),
  candidates: z.array(foodCandidateSchema),
  past_foods: z
    .array(pastFoodSchema)
    .describe('Foods of the log that match, also with a different spelling.'),
});

/** Create an own food, or edit it when `id` is given. */
export const saveFoodInputSchema = z.object({
  id: foodKeySchema.optional().describe('own:<id> to edit that food.'),
  copy_from: foodKeySchema
    .optional()
    .describe(
      'Start from a copy of this own food or catalog food. Other fields change it.',
    ),
  replaces: catalogKeySchema
    .nullable()
    .optional()
    .describe(
      'Catalog food that this own food corrects. Search then gives this food. Null stops that.',
    ),
  name: nameSchema.optional().describe('Required for a new food.'),
  aliases: z.array(nameSchema).max(50).optional(),
  brand: nameSchema.nullable().optional(),
  basis: z.enum(['per_100g', 'per_serving']).optional(),
  serving_grams: z.number().positive().nullable().optional(),
  nutrients: nutrientsInputSchema.optional(),
  serving_weights: z.array(servingWeightSchema).max(50).optional(),
  estimate: z.boolean().optional(),
  flags: z
    .array(z.string().trim().min(1).max(100))
    .max(20)
    .optional()
    .describe(
      'Doubts about the data. A copy keeps the flags of its source. Send [] after you correct the values.',
    ),
  source_url: z.url().nullable().optional(),
  source_note: z.string().max(1000).nullable().optional(),
  image_ids: imageIdsSchema.optional(),
  version: versionInputSchema.optional(),
  repeat_key: repeatKeySchema.optional(),
});

/** Schema of: own food. */
export const ownFoodSchema = foodItemSchema.extend({
  id: foodKeySchema,
  version: z.int(),
  replaces: catalogKeySchema
    .nullable()
    .describe('Catalog food that this own food replaces.'),
  source_url: z.string().nullable(),
  images: z.array(imageRefSchema),
  times_logged: z.int(),
  last_logged: z
    .string()
    .nullable()
    .describe('Time last eaten, or the food day if the time is not known.'),
  deleted: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** Type of: food item. */
export type FoodItem = z.infer<typeof foodItemSchema>;
/** Type of: portion. */
export type Portion = z.infer<typeof portionSchema>;
/** Type of: food candidate. */
export type FoodCandidate = z.infer<typeof foodCandidateSchema>;
/** Type of: search food input. */
export type SearchFoodInput = z.infer<typeof searchFoodInputSchema>;
/** Type of: past food. */
export type PastFood = z.infer<typeof pastFoodSchema>;
/** Type of: search food output. */
export type SearchFoodOutput = z.infer<typeof searchFoodOutputSchema>;
/** Type of: save food input. */
export type SaveFoodInput = z.infer<typeof saveFoodInputSchema>;
/** Type of: own food. */
export type OwnFood = z.infer<typeof ownFoodSchema>;
