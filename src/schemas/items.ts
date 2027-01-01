/** @fileoverview Read, delete and restore a saved item of any kind. */
import {z} from 'zod';
import {repeatKeySchema, versionInputSchema} from './common.ts';
import {foodItemSchema, ownFoodSchema} from './foods.ts';
import {imageSchema} from './images.ts';
import {daySummarySchema, logEntrySchema, waterEntrySchema} from './log.ts';
import {recipeSchema, savedMealSchema, scaleSchema} from './recipes.ts';
import {menuItemSchema} from './restaurants.ts';

const ITEM_ID =
  /^(?!menu:)[a-z][a-z0-9]*:[a-z0-9]+$|^menu:[a-z0-9-]+\/[a-z0-9-]+(\/[a-z0-9-]+)?$/;

/** The ID of anything that can be read, deleted or restored. */
export const itemIdSchema = z
  .string()
  .regex(ITEM_ID)
  .describe(
    'entry:, water:, image:, own:, recipe:, meal: or menu:<restaurant>/<item>.',
  );

/** Read one item by `id`, or list one kind. */
export const getItemInputSchema = z
  .object({
    id: itemIdSchema.optional(),
    list: z.enum(['own', 'recipe', 'meal', 'menu']).optional(),
    text: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe('With list: name, tag, ingredient or restaurant contains.'),
    include_deleted: z.boolean().default(false),
    scale: scaleSchema
      .optional()
      .describe('With a recipe ID: show it scaled. Nothing is saved.'),
    sort: z
      .enum(['name', 'newest', 'last_eaten', 'most_eaten'])
      .optional()
      .describe('Sort a list.'),
    tag: z.string().trim().min(1).max(50).optional().describe('Recipe tag.'),
    limit: z.int().min(1).max(100).default(25),
    offset: z.int().min(0).default(0),
  })
  .refine(i => (i.id === undefined) !== (i.list === undefined), {
    message: 'Give id or list, not both.',
  })
  .refine(i => i.tag === undefined || i.list === 'recipe', {
    message: 'tag works only with list recipe.',
  })
  .refine(
    i =>
      i.sort === undefined ||
      i.list === 'own' ||
      i.list === 'recipe' ||
      i.list === 'meal',
    {message: 'sort works with list own, recipe or meal.'},
  );

/** Exactly one kind of field is filled. The others are absent. */
export const getItemOutputSchema = z.object({
  food: foodItemSchema.optional().describe('For the ID of a catalog food.'),
  own_foods: z.array(ownFoodSchema).optional(),
  recipes: z.array(recipeSchema).optional(),
  saved_meals: z.array(savedMealSchema).optional(),
  menu_items: z.array(menuItemSchema).optional(),
  entry: logEntrySchema.optional(),
  image: imageSchema.optional(),
  water: waterEntrySchema.optional(),
  total: z.int().describe('Number of matches before limit and offset.'),
});

const removableIdSchema = z
  .string()
  .regex(
    /^(entry|water|image|own|recipe|meal):[a-z0-9]+$|^menu:[a-z0-9-]+\/[a-z0-9-]+$/,
  )
  .describe(
    'entry:, water:, image:, own:, recipe:, meal: or menu:<restaurant>/<item>.',
  );

/** Schema of: delete item input. */
export const deleteItemInputSchema = z.object({
  id: removableIdSchema,
  version: versionInputSchema.optional(),
  repeat_key: repeatKeySchema.optional(),
});
/** Schema of: restore item input. */
export const restoreItemInputSchema = z.object({
  id: removableIdSchema,
  version: versionInputSchema.optional(),
  repeat_key: repeatKeySchema.optional(),
});

/** Schema of: remove output. */
export const removeOutputSchema = z.object({
  id: z.string(),
  deleted: z.boolean().describe('The state after the call.'),
  changed: z.boolean().describe('False when it was already so.'),
  name: z.string(),
  version: z
    .int()
    .nullable()
    .describe('The present version. null for images and menu items.'),
  day: daySummarySchema.nullable().describe('For food and water entries.'),
});

/** Type of: get item input. */
export type GetItemInput = z.infer<typeof getItemInputSchema>;
/** Type of: get item output. */
export type GetItemOutput = z.infer<typeof getItemOutputSchema>;
/** Type of: delete item input. */
export type DeleteItemInput = z.infer<typeof deleteItemInputSchema>;
/** Type of: restore item input. */
export type RestoreItemInput = z.infer<typeof restoreItemInputSchema>;
/** Type of: remove output. */
export type RemoveOutput = z.infer<typeof removeOutputSchema>;
