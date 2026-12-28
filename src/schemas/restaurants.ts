/** @fileoverview Restaurant menus. */
import {z} from 'zod';
import {
  foodKeySchema,
  nameSchema,
  nutrientsInputSchema,
  slugSchema,
} from './common.ts';
import {foodItemSchema} from './foods.ts';

/** Values of: source kinds. */
export const SOURCE_KINDS = [
  'official',
  'menu_photo',
  'label',
  'delivery_app',
  'estimate',
] as const;

/** Schema of: menu source. */
export const menuSourceSchema = z.object({
  kind: z.enum(SOURCE_KINDS),
  url: z.url().nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
  checked_on: z.iso.date(),
});

/** Nutrients are for one serving as printed on the menu. No micros. */
export const menuSizeInputSchema = z.object({
  slug: slugSchema.optional().describe('Default: made from the label.'),
  label: nameSchema,
  is_default: z.boolean().optional(),
  grams: z.number().positive().nullable().optional(),
  ml: z.number().positive().nullable().optional(),
  nutrients: nutrientsInputSchema.omit({micros: true}).optional(),
  price_inr: z.number().nonnegative().nullable().optional(),
  source: menuSourceSchema
    .optional()
    .describe('Without a source the value is saved as an estimate.'),
});

/**
 * Create or update one menu item. A repeat with the same slugs updates the
 * rows. Sizes that are not sent stay as they are.
 */
export const saveMenuItemInputSchema = z.object({
  restaurant: z.object({
    slug: slugSchema.optional().describe('Default: made from the name.'),
    name: nameSchema,
    aliases: z.array(nameSchema).max(50).optional(),
  }),
  slug: slugSchema.optional().describe('Default: made from the name.'),
  name: nameSchema,
  aliases: z.array(nameSchema).max(50).optional(),
  category: nameSchema.nullable().optional(),
  allergens: z.string().max(500).nullable().optional(),
  sizes: z.array(menuSizeInputSchema).min(1).max(30),
});

/** Schema of: menu item. */
export const menuItemSchema = z.object({
  id: z.string().describe('menu:<restaurant>/<item>'),
  restaurant: z.string(),
  name: z.string(),
  aliases: z.array(z.string()),
  category: z.string().nullable(),
  allergens: z.string().nullable(),
  active: z.boolean(),
  sizes: z.array(
    z.object({
      food: foodItemSchema.extend({food_key: foodKeySchema}),
      label: z.string(),
      is_default: z.boolean(),
      ml: z.number().nullable(),
      price_inr: z.number().nullable(),
      source_kind: z.enum(SOURCE_KINDS),
      source_url: z.string().nullable(),
      checked_on: z.string(),
    }),
  ),
});

/** The file format of `npm run menu:import`. */
export const menuFileSchema = z.object({
  restaurant: saveMenuItemInputSchema.shape.restaurant,
  source: menuSourceSchema
    .optional()
    .describe('Used for each size that names no source.'),
  items: z.array(saveMenuItemInputSchema.omit({restaurant: true})).min(1),
});

/** Type of: source kind. */
export type SourceKind = (typeof SOURCE_KINDS)[number];
/** Type of: menu source. */
export type MenuSource = z.infer<typeof menuSourceSchema>;
/** Type of: menu size input. */
export type MenuSizeInput = z.infer<typeof menuSizeInputSchema>;
/** Type of: save menu item input. */
export type SaveMenuItemInput = z.infer<typeof saveMenuItemInputSchema>;
/** Type of: menu item. */
export type MenuItem = z.infer<typeof menuItemSchema>;
/** Type of: menu file. */
export type MenuFile = z.infer<typeof menuFileSchema>;
