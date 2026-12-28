/** @fileoverview The food sources of the open catalog. */
import {z} from 'zod';

/** The kinds of food source that the catalog build can read. */
export const SOURCE_TYPES = ['healthify', 'indb', 'usda', 'food_file'] as const;

/** Schema of: food source. */
export const foodSourceSchema = z.object({
  prefix: z.string().describe('Start of the food keys, for example usda.'),
  type: z.enum(SOURCE_TYPES),
  name: z.string(),
  version: z.string().nullable(),
  license: z.string().nullable(),
  attribution: z.string().nullable(),
  url: z.string().nullable(),
  sha256: z.string().describe('Hash of the input files.'),
  food_count: z
    .int()
    .nonnegative()
    .describe('Number of foods that the search can find.'),
});

/** Schema of: list sources output. The first source has the highest priority. */
export const listSourcesOutputSchema = z.object({
  built_at: z
    .string()
    .nullable()
    .describe('Time of the catalog build. Null when there is no catalog.'),
  sources: z.array(foodSourceSchema),
});

/** Type of: source type. */
export type SourceType = (typeof SOURCE_TYPES)[number];
/** Type of: food source. */
export type FoodSource = z.infer<typeof foodSourceSchema>;
/** Type of: list sources output. */
export type ListSourcesOutput = z.infer<typeof listSourcesOutputSchema>;
