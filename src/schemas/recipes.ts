/** @fileoverview Recipes and saved meals. */
import {z} from 'zod';
import {imageIdsSchema, imageRefSchema} from './images.ts';
import {
  amountSchema,
  foodKeySchema,
  nameSchema,
  nutrientsInputSchema,
  nutrientsSchema,
  repeatKeySchema,
  unitSchema,
} from './common.ts';

const groupSchema = z.string().trim().min(1).max(100).nullable();

/** One more link of a recipe, for example a video. */
export const recipeLinkSchema = z.object({
  url: z.string(),
  title: z.string().nullable(),
});

/** A link in a request. Without a title, the title is `null`. */
export const recipeLinkInputSchema = recipeLinkSchema.extend({
  url: z.url(),
  title: z.string().trim().min(1).max(200).nullable().default(null),
});

/**
 * A food with an amount, inside a recipe or a saved meal. In an edit, send the
 * whole list in the new order. A line with only `id` keeps the old line.
 */
export const ingredientInputSchema = z.object({
  id: z.string().optional().describe('ID of an existing line.'),
  food_key: foodKeySchema.optional(),
  name: nameSchema
    .optional()
    .describe('Wins over the food name. Required without food_key.'),
  amount: amountSchema.nullable().optional(),
  unit: unitSchema.nullable().optional(),
  grams: z.number().positive().nullable().optional(),
  state: z.enum(['raw', 'cooked']).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  group: groupSchema
    .optional()
    .describe('For example "Filling". null = no group.'),
  nutrients: nutrientsInputSchema
    .optional()
    .describe('For this amount. They win over the food.'),
  estimate: z.boolean().optional(),
});

/** Schema of: ingredient. */
export const ingredientSchema = z.object({
  id: z.string(),
  food_key: foodKeySchema.nullable(),
  name: z.string(),
  amount: z.number().nullable(),
  unit: z.string().nullable(),
  grams: z.number().nullable(),
  state: z.enum(['raw', 'cooked']).nullable(),
  note: z.string().nullable(),
  group: z.string().nullable(),
  nutrients: nutrientsSchema.describe('A stored copy, for this amount.'),
  estimate: z.boolean(),
});

/** Nutrients with the names of the lines that have no value for them. */
export const nutritionSumSchema = z.object({
  nutrients: nutrientsSchema.describe(
    'Sum of the known values. The value is null when no line has one.',
  ),
  missing: z
    .array(z.object({nutrient: z.string(), names: z.array(z.string())}))
    .describe('A nutrient listed here is a minimum, not a full total.'),
});

/** Schema of: recipe. */
export const recipeSchema = z.object({
  id: foodKeySchema,
  version: z.int(),
  name: z.string(),
  aliases: z.array(z.string()),
  ingredients: z.array(ingredientSchema),
  steps: z.array(z.string()),
  prep_min: z.number().nullable(),
  cook_min: z.number().nullable(),
  total_min: z.number().nullable(),
  servings: z.number().nullable(),
  cooked_grams: z.number().nullable(),
  tags: z.array(z.string()),
  notes: z.string().nullable(),
  source_url: z.string().nullable(),
  links: z.array(recipeLinkSchema),
  import_key: z.string().nullable(),
  total: nutritionSumSchema,
  per_serving: nutrientsSchema.nullable(),
  per_100g: nutrientsSchema.nullable(),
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

/** Schema of: scale. */
export const scaleSchema = z
  .object({
    servings: z.number().positive().optional(),
    factor: z.number().positive().optional(),
  })
  .refine(s => (s.servings === undefined) !== (s.factor === undefined), {
    message: 'Give servings or factor, not both.',
  });

/** Create a recipe, or edit it when `id` and `version` are given. */
export const saveRecipeInputSchema = z.object({
  id: foodKeySchema.optional().describe('recipe:<id> to edit that recipe.'),
  version: z
    .int()
    .optional()
    .describe(
      'Required with id: the version you read. An old one is an error.',
    ),
  copy_from: foodKeySchema
    .optional()
    .describe('Save as a copy of this recipe.'),
  scale: scaleSchema.optional().describe('With copy_from: scale the copy.'),
  refresh_nutrients: z
    .boolean()
    .optional()
    .describe('With id: get new values for the ingredients and show changes.'),
  name: nameSchema.optional(),
  aliases: z.array(nameSchema).max(50).optional(),
  ingredients: z.array(ingredientInputSchema).min(1).max(100).optional(),
  steps: z.array(z.string().trim().min(1).max(2000)).max(100).optional(),
  prep_min: z.number().nonnegative().nullable().optional(),
  cook_min: z.number().nonnegative().nullable().optional(),
  servings: z.number().positive().nullable().optional(),
  cooked_grams: z.number().positive().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(50).optional(),
  notes: z.string().max(5000).nullable().optional(),
  source_url: z.url().nullable().optional().describe('The main source.'),
  links: z
    .array(recipeLinkInputSchema)
    .max(20)
    .optional()
    .describe('More links. In an edit, send the full list.'),
  import_key: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      'Your own ID, for an import. If a recipe has it, Crumb writes nothing and gives that recipe.',
    ),
  image_ids: imageIdsSchema.optional(),
  repeat_key: repeatKeySchema.optional(),
});

/** Schema of: nutrient change. */
export const nutrientChangeSchema = z.object({
  ingredient: z.string(),
  nutrient: z.string(),
  before: z.number().nullable(),
  after: z.number().nullable(),
});

/** Schema of: ingredient that a refresh did not change. */
export const notRefreshedSchema = z.object({
  ingredient: z.string(),
  food_key: foodKeySchema,
  reason: z.enum(['missing', 'deleted']),
});

/** Schema of: save recipe output. */
export const saveRecipeOutputSchema = z.object({
  recipe: recipeSchema,
  already_there: z
    .boolean()
    .describe('True = a recipe has this import_key. Crumb wrote nothing.'),
  changes: z
    .array(nutrientChangeSchema)
    .describe('The values that a refresh changed.'),
  not_refreshed: z
    .array(notRefreshedSchema)
    .describe('Lines that keep their old values, because the food is gone.'),
});

/** Schema of: saved meal. */
export const savedMealSchema = z.object({
  id: foodKeySchema,
  version: z.int(),
  name: z.string(),
  aliases: z.array(z.string()),
  items: z.array(ingredientSchema),
  notes: z.string().nullable(),
  total: nutritionSumSchema,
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

/** Create a saved meal, or edit it when `id` and `version` are given. */
export const saveMealInputSchema = z.object({
  id: foodKeySchema.optional().describe('meal:<id> to edit that saved meal.'),
  version: z.int().optional().describe('Required with id.'),
  copy_from: foodKeySchema.optional(),
  name: nameSchema.optional(),
  aliases: z.array(nameSchema).max(50).optional(),
  items: z.array(ingredientInputSchema).min(1).max(50).optional(),
  notes: z.string().max(5000).nullable().optional(),
  image_ids: imageIdsSchema.optional(),
  repeat_key: repeatKeySchema.optional(),
});

/** Type of: ingredient input. */
export type IngredientInput = z.infer<typeof ingredientInputSchema>;
/** Type of: ingredient. */
export type Ingredient = z.infer<typeof ingredientSchema>;
/** Type of: nutrition sum. */
export type NutritionSum = z.infer<typeof nutritionSumSchema>;
/** Type of: recipe link. */
export type RecipeLink = z.infer<typeof recipeLinkSchema>;
/** Type of: recipe. */
export type Recipe = z.infer<typeof recipeSchema>;
/** Type of: scale. */
export type Scale = z.infer<typeof scaleSchema>;
/** Type of: save recipe input. */
export type SaveRecipeInput = z.infer<typeof saveRecipeInputSchema>;
/** Type of: save recipe output. */
export type SaveRecipeOutput = z.infer<typeof saveRecipeOutputSchema>;
/** Type of: nutrient change. */
export type NutrientChange = z.infer<typeof nutrientChangeSchema>;
/** Type of: ingredient that a refresh did not change. */
export type NotRefreshed = z.infer<typeof notRefreshedSchema>;
/** Type of: saved meal. */
export type SavedMeal = z.infer<typeof savedMealSchema>;
/** Type of: save meal input. */
export type SaveMealInput = z.infer<typeof saveMealInputSchema>;
