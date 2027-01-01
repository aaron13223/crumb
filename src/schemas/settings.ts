/** @fileoverview Meal times and the start of the food day. */
import {z} from 'zod';
import {mealSchema} from './common.ts';

/** A local clock time, HH:MM, from 00:00 to 23:59. */
export const clockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** A meal and the time when it starts. */
export const mealStartSchema = z.object({
  time: clockTimeSchema,
  meal: mealSchema,
});

/** The settings in effect. */
export const settingsSchema = z.object({
  meal_times: z
    .array(mealStartSchema)
    .describe(
      'The start of each meal. The last meal continues past midnight until the first start.',
    ),
  day_start: clockTimeSchema.describe(
    'The local time when a new food day starts.',
  ),
});

/** The answer of a settings call. Only `settingsSchema` is stored. */
export const settingsOutputSchema = settingsSchema.extend({
  time_zone: z
    .string()
    .describe('Read only. The server configuration sets it.'),
  glass_ml: z.number().positive().describe('Read only. The size of a glass.'),
  bottle_ml: z.number().positive().describe('Read only. The size of a bottle.'),
});

/** Fields to change. A field that is left out stays the same. */
export const saveSettingsInputSchema = z.object({
  meal_times: z
    .array(mealStartSchema)
    .max(24)
    .optional()
    .describe(
      'The start of each meal. The last meal continues past midnight until the first start.',
    ),
  day_start: clockTimeSchema
    .optional()
    .describe('The local time when a new food day starts.'),
});

/** Type of: local clock time. */
export type ClockTime = z.infer<typeof clockTimeSchema>;
/** Type of: meal start. */
export type MealStart = z.infer<typeof mealStartSchema>;
/** Type of: user settings. */
export type UserSettings = z.infer<typeof settingsSchema>;
/** Type of: settings output. */
export type SettingsOutput = z.infer<typeof settingsOutputSchema>;
/** Type of: save settings input. */
export type SaveSettingsInput = z.infer<typeof saveSettingsInputSchema>;
