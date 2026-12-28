/** @fileoverview Import entries from another food log. */
import {z} from 'zod';
import {
  amountSchema,
  eatenAtSchema,
  foodDaySchema,
  mealSchema,
} from './common.ts';
import {foodCandidateSchema} from './foods.ts';
import {logItemShape, waterUnitSchema} from './log.ts';

const IMPORT_STATUSES = ['added', 'already_there', 'unsure', 'error'] as const;

const importWaterSchema = z.object({
  amount: amountSchema,
  unit: waterUnitSchema.describe('ml, l, glass or bottle.'),
});

/** Schema of: one imported entry. */
export const importEntrySchema = z
  .object({
    client_id: z
      .string()
      .min(1)
      .max(200)
      .describe(
        'Your own ID of this entry. Crumb adds an entry with the same ID only one time.',
      ),
    ...logItemShape,
    food_day: foodDaySchema
      .optional()
      .describe(
        'Food day, YYYY-MM-DD. Send either field: food_day or eaten_at is necessary.',
      ),
    eaten_at: eatenAtSchema
      .optional()
      .describe(
        'Time with offset. Send either field: food_day or eaten_at is necessary.',
      ),
    meal: mealSchema
      .optional()
      .describe(
        'A meal is necessary for food without a time. Send meal for the food.',
      ),
    water: importWaterSchema
      .optional()
      .describe('Water instead of food. Send amount and unit.'),
  })
  .omit({image_ids: true})
  .describe(
    'An entry to import. A food_day or eaten_at is necessary. A meal is necessary for food without a time.',
  );

/** Schema of: import log input. */
export const importLogInputSchema = z.object({
  entries: z
    .array(importEntrySchema)
    .min(1)
    .max(500)
    .describe(
      'At most 50 entries can have words. Crumb writes all entries or none.',
    ),
  dry_run: z
    .boolean()
    .default(false)
    .describe('True = check the entries and write nothing.'),
  learn: z
    .boolean()
    .default(false)
    .describe('True = remember the food match for entries with words.'),
});

const importResultSchema = z.object({
  index: z.int().describe('Position in entries, from 0.'),
  client_id: z.string().describe('The client_id that the entry sent.'),
  status: z
    .enum(IMPORT_STATUSES)
    .describe(
      'With dry_run or a problem, status added means the entry would be added.',
    ),
  row_ids: z
    .array(z.string())
    .describe(
      'The row IDs of the entry. For status added in a dry run or with a problem, row_ids is empty.',
    ),
  error: z
    .object({code: z.string(), message: z.string()})
    .nullable()
    .describe('The problem, or null when the entry has no problem.'),
  not_sure_because: z
    .array(z.string())
    .describe('The reasons for status unsure.'),
  candidates: z
    .array(foodCandidateSchema)
    .max(3)
    .describe('At most three foods that the entry can match.'),
  notes: z.array(z.string()).describe('More information about the result.'),
});

/** Schema of: import log output. */
export const importLogOutputSchema = z.object({
  written: z.boolean().describe('True when Crumb wrote all entries.'),
  dry_run: z
    .boolean()
    .describe('True when Crumb checked the entries and wrote nothing.'),
  added: z.int().describe('Number of entries that Crumb added or would add.'),
  already_there: z
    .int()
    .describe('Number of entries with a client_id that Crumb knows.'),
  problems: z.int().describe('Number of entries with a problem.'),
  results: z
    .array(importResultSchema)
    .describe('One result for each entry, in the same order.'),
  food_days: z
    .array(foodDaySchema)
    .describe('Each day that changed or would change.'),
});

/** Type of: one imported entry. */
export type ImportEntry = z.infer<typeof importEntrySchema>;
/** Type of: import status. */
export type ImportStatus = (typeof IMPORT_STATUSES)[number];
/** Type of: one import result. */
export type ImportResult = z.infer<typeof importResultSchema>;
/** Type of: import log input. */
export type ImportLogInput = z.infer<typeof importLogInputSchema>;
/** Type of: import log output. */
export type ImportLogOutput = z.infer<typeof importLogOutputSchema>;
