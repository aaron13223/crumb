/** @fileoverview Food log, water, goals and history. */
import {z} from 'zod';
import {imageIdsSchema, imageRefSchema} from './images.ts';
import {
  amountSchema,
  eatenAtSchema,
  foodDaySchema,
  foodKeySchema,
  mealSchema,
  nameSchema,
  nutrientsInputSchema,
  nutrientsSchema,
  repeatKeySchema,
  unitSchema,
  versionInputSchema,
} from './common.ts';
import {foodCandidateSchema} from './foods.ts';
import {ingredientInputSchema, nutritionSumSchema} from './recipes.ts';

/** `entry:<id>` for food and `water:<id>` for water. */
export const logIdSchema = z.string().regex(/^(entry|water):[a-z0-9]+$/);

const timeAssumedSchema = z
  .boolean()
  .describe('True = eaten_at is the usual time of the meal, not a known time.');

const madeBySchema = z
  .object({repeat_key: z.string(), item: z.int().nullable()})
  .nullable()
  .describe('The call that made the entry.');

/** Schema of: log entry. */
export const logEntrySchema = z.object({
  id: logIdSchema,
  food_day: foodDaySchema,
  eaten_at: z.string().nullable(),
  meal: mealSchema,
  name: z.string(),
  amount: z.number().nullable(),
  unit: z.string().nullable(),
  grams: z.number().nullable(),
  nutrients: nutrientsSchema,
  food_key: foodKeySchema.nullable(),
  source: z
    .string()
    .describe('Where the values are from: a food kind, "stated" or "import".'),
  exact_words: z.string().nullable(),
  flags: z.array(z.string()),
  images: z.array(imageRefSchema),
  logged_from: foodKeySchema
    .nullable()
    .describe('The saved meal that this entry came from.'),
  log_group: z
    .string()
    .nullable()
    .describe('The same for all entries of one logged item.'),
  made_by: madeBySchema,
  time_assumed: timeAssumedSchema,
  version: z.int(),
  deleted: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** Schema of: water entry. */
export const waterEntrySchema = z.object({
  id: logIdSchema,
  food_day: foodDaySchema,
  eaten_at: z.string().nullable(),
  ml: z.number(),
  exact_words: z.string().nullable(),
  made_by: madeBySchema,
  time_assumed: timeAssumedSchema,
  version: z.int(),
  deleted: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** Values of: goal metrics. */
export const GOAL_METRICS = [
  'kcal',
  'protein_g',
  'carbs_g',
  'fat_g',
  'saturated_fat_g',
  'fibre_g',
  'sugar_g',
  'sodium_mg',
  'potassium_mg',
  'water_ml',
] as const;

/** Values of: goal kinds. */
export const GOAL_KINDS = ['target', 'minimum', 'maximum', 'range'] as const;

/** Values of: day status. A day without a status has `null`. */
export const DAY_STATUSES = ['complete', 'incomplete', 'fast'] as const;

/** Schema of: day status. */
export const dayStatusSchema = z.enum(DAY_STATUSES);

/** Schema of: goal. */
export const goalSchema = z.object({
  metric: z.enum(GOAL_METRICS),
  kind: z.enum(GOAL_KINDS),
  amount: z
    .number()
    .nonnegative()
    .nullable()
    .describe(
      'For a range, the minimum. null ends the goal from start_date on.',
    ),
  amount_max: z
    .number()
    .nonnegative()
    .optional()
    .describe('Only for a range: the maximum.'),
  start_date: foodDaySchema,
});

/** Schema of: set goal input. */
export const setGoalInputSchema = z.object({
  goals: z
    .array(goalSchema.extend({start_date: foodDaySchema.optional()}))
    .max(10)
    .optional()
    .describe(
      'Without start_date a goal starts today. Leave out to read the goals.',
    ),
});

/** Schema of: set goal output. */
export const setGoalOutputSchema = z.object({
  goals: z.array(goalSchema).describe('All goals that are active today.'),
  history: z
    .array(goalSchema)
    .describe('Each stored goal, by metric and start_date.'),
});

/** Schema of: day summary. */
export const daySummarySchema = z.object({
  food_day: foodDaySchema,
  entry_count: z.int(),
  total: nutritionSumSchema,
  water_ml: z.number().nullable().describe('null = no water logged.'),
  goals: z.array(goalSchema).describe('The goals of this day.'),
  status: dayStatusSchema.nullable().describe('null = not stated.'),
  status_version: z
    .int()
    .describe('Send it as version in set_day. 0 = no status was ever stored.'),
});

/** One meal subtotal of a food day. */
export const mealSubtotalSchema = z.object({
  meal: mealSchema,
  entry_count: z.int(),
  total: nutritionSumSchema,
  first_eaten_at: z
    .string()
    .nullable()
    .describe('The first known time. null = no time is known.'),
  last_eaten_at: z.string().nullable(),
});

/** A food day with its meal subtotals. */
export const logDaySchema = daySummarySchema.extend({
  meals: z.array(mealSubtotalSchema),
});

/** Which of day, time and meal Crumb had to fill in. */
export const assumedSchema = z.array(z.enum(['food_day', 'eaten_at', 'meal']));

/** Changes to a recipe or saved meal, for one log call only. */
export const logChangesSchema = z.object({
  remove: z
    .array(z.string())
    .optional()
    .describe('Line IDs to leave out. The tool get_item shows them.'),
  set: z
    .array(ingredientInputSchema.extend({id: z.string()}))
    .optional()
    .describe('Lines to change, by line ID.'),
  add: z.array(ingredientInputSchema).optional(),
});

/** Schema of: unit of water. */
export const waterUnitSchema = z.enum(['ml', 'l', 'glass', 'bottle']);

const whenShape = {
  food_day: foodDaySchema.optional(),
  eaten_at: eatenAtSchema.optional(),
  meal: mealSchema.optional(),
};

const estimateSchema = z
  .boolean()
  .describe(
    'True = the values are an estimate. It wins over the mark of the food.',
  );

const scaleToKcalSchema = z.number().positive().max(100_000);

/** The fields of a log item, before the check for the food. */
export const logItemShape = {
  words: nameSchema.optional().describe('Food words to search for.'),
  food_key: foodKeySchema.optional(),
  name: nameSchema.optional().describe('With nutrients, or to rename.'),
  amount: amountSchema.optional(),
  unit: unitSchema
    .optional()
    .describe('For example g, katori, piece, serving.'),
  grams: z.number().positive().optional(),
  nutrients: nutrientsInputSchema
    .optional()
    .describe(
      'Stated values for the whole amount. They always win. The other values do not change.',
    ),
  scale_to_kcal: scaleToKcalSchema
    .optional()
    .describe(
      'The kcal that the user stated. With food_key or words: Crumb calculates the amount and scales all nutrients. Do not send amount, grams or nutrients. unit is optional.',
    ),
  estimate: estimateSchema.optional(),
  changes: logChangesSchema
    .optional()
    .describe('Only for a recipe or saved meal: changes for this log.'),
  exact_words: z.string().max(1000).optional(),
  image_ids: imageIdsSchema.optional(),
  ...whenShape,
};

/** One of: words, a food_key, or a name with stated nutrients. */
export const logItemSchema = z
  .object(logItemShape)
  .refine(
    i =>
      i.words !== undefined ||
      i.food_key !== undefined ||
      (i.name !== undefined && i.nutrients !== undefined),
    {message: 'Give words, a food_key, or a name with nutrients.'},
  )
  .describe(
    'An item with its own food_day or eaten_at takes no day, time or meal from the call.',
  );

/** Schema of: log food input. */
export const logFoodInputSchema = z.object({
  items: z.array(logItemSchema).min(1).max(15),
  ...whenShape,
  image_ids: imageIdsSchema.optional(),
  repeat_key: repeatKeySchema.optional(),
});

const unsureItemSchema = z.object({
  index: z.int().describe('Position in `items`, from 0.'),
  words: z.string(),
  sure: z.boolean(),
  not_sure_because: z.array(z.string()),
  candidates: z.array(foodCandidateSchema),
});

/** `logged` false means that nothing was written. */
export const logFoodOutputSchema = z.object({
  logged: z.boolean(),
  entries: z.array(logEntrySchema),
  unsure: z
    .array(unsureItemSchema)
    .describe('When logged is false: choose a food_key for each and resend.'),
  assumed: assumedSchema,
  item_assumed: z
    .array(z.object({index: z.int(), assumed: assumedSchema}))
    .describe('What Crumb filled in for each item.'),
  days: z.array(daySummarySchema).describe('Each day that changed.'),
  notes: z.array(z.string()),
  day: daySummarySchema.nullable(),
});

/** Schema of: log water input. */
export const logWaterInputSchema = z.object({
  amount: amountSchema,
  unit: waterUnitSchema,
  food_day: whenShape.food_day,
  eaten_at: whenShape.eaten_at,
  exact_words: z.string().max(1000).optional(),
  repeat_key: repeatKeySchema.optional(),
});

/** Schema of: log water output. */
export const logWaterOutputSchema = z.object({
  entry: waterEntrySchema,
  assumed: assumedSchema,
  notes: z.array(z.string()),
  day: daySummarySchema,
});

/** Correct or move one food or water entry. Fields left out stay the same. */
export const updateEntryInputSchema = z.object({
  id: logIdSchema,
  ...whenShape,
  eaten_at: eatenAtSchema
    .nullable()
    .optional()
    .describe('A new time does not move the food day. Send food_day for that.'),
  food_key: foodKeySchema.optional().describe('Replace the food.'),
  name: nameSchema.optional(),
  amount: amountSchema
    .optional()
    .describe('A new amount scales the nutrients. For water: with unit.'),
  unit: unitSchema.optional().describe('Send amount with a new unit.'),
  grams: z
    .number()
    .positive()
    .nullable()
    .optional()
    .describe('New grams scale the nutrients.'),
  nutrients: nutrientsInputSchema
    .optional()
    .describe('Replaces only the values that are given.'),
  scale_to_kcal: scaleToKcalSchema
    .optional()
    .describe(
      'The kcal that the user stated. Scales the amount and all nutrients. Do not send amount, grams or nutrients. Send unit only with food_key.',
    ),
  exact_words: z.string().max(1000).nullable().optional(),
  learn: z
    .boolean()
    .optional()
    .describe('With food_key: remember this food for the words of the entry.'),
  image_ids: imageIdsSchema.optional(),
  estimate: estimateSchema.optional(),
  to_version: z
    .int()
    .positive()
    .optional()
    .describe(
      'Go back to this old version. Only id, version and repeat_key can go with it.',
    ),
  version: versionInputSchema.optional(),
  repeat_key: repeatKeySchema.optional(),
});

/** Schema of: update entry output. */
export const updateEntryOutputSchema = z.object({
  entry: logEntrySchema.nullable(),
  water: waterEntrySchema.nullable(),
  notes: z.array(z.string()),
  days: z.array(daySummarySchema).describe('Each day that changed.'),
});

const ONE_TO_50 = 'Send 1 to 50 entries.';

const entryVersionSchema = z.strictObject({
  id: logIdSchema,
  version: z.int().positive(),
});

/** Copy one entry, exact versions, one meal of a day, or a whole day. */
export const copyEntriesInputSchema = z
  .object({
    entry_id: logIdSchema.optional(),
    from_day: foodDaySchema.optional(),
    from_meal: mealSchema.optional(),
    entries: z
      .array(entryVersionSchema)
      .min(1, ONE_TO_50)
      .max(50, ONE_TO_50)
      .optional()
      .describe('Exact versions, present or old.'),
    to_day: foodDaySchema.optional().describe('Default: today.'),
    to_meal: mealSchema.optional().describe('Default: the same meal.'),
    eaten_at: eatenAtSchema.optional(),
    include_water: z
      .boolean()
      .default(false)
      .describe('With a whole day: copy its water too.'),
    repeat_key: repeatKeySchema.optional(),
  })
  .refine(
    i =>
      [i.entry_id, i.from_day, i.entries].filter(value => value !== undefined)
        .length === 1,
    {message: 'Give exactly one of entry_id, from_day or entries.'},
  )
  .superRefine((input, context) => {
    const seen = new Set<string>();
    input.entries?.forEach(({id}, index) => {
      if (seen.has(id)) {
        context.addIssue({
          code: 'custom',
          path: ['entries', index],
          message: `${id} is in entries two times. Send each ID one time.`,
        });
      }
      seen.add(id);
    });
  });

/** Schema of: copy entries output. */
export const copyEntriesOutputSchema = z.object({
  entries: z.array(logEntrySchema),
  water: z.array(waterEntrySchema),
  notes: z.array(z.string()),
  day: daySummarySchema,
});

/** Schema of: set day input. */
export const setDayInputSchema = z.object({
  food_day: foodDaySchema,
  status: z
    .enum(DAY_STATUSES, {
      error:
        'Send status complete, incomplete, fast or null. null clears the status.',
    })
    .nullable()
    .describe(
      'fast: no food. incomplete: food is missing from the log. null clears.',
    ),
  version: versionInputSchema
    .optional()
    .describe('The status_version of the day that you read.'),
  repeat_key: repeatKeySchema.optional(),
});

/** Schema of: set day output. */
export const setDayOutputSchema = z.object({
  food_day: foodDaySchema,
  status: dayStatusSchema.nullable().describe('The status that applies now.'),
  version: z.int().describe('The new version of the status.'),
  entry_count: z.int(),
});

/** Schema of: get log input. */
export const getLogInputSchema = z.object({
  from: foodDaySchema.optional().describe('Default: today.'),
  to: foodDaySchema.optional().describe('Default: the same as from.'),
  view: z
    .enum(['entries', 'day', 'week', 'month'])
    .default('entries')
    .describe('entries, or averages for each day, week or month.'),
  meal: mealSchema.optional(),
  food_key: foodKeySchema.optional(),
  text: z.string().trim().min(1).max(200).optional(),
  include_deleted: z.boolean().default(false),
  limit: z.int().min(1).max(200).default(100),
  cursor: z.string().optional().describe('next_cursor of the last page.'),
});

/** Schema of: period average. */
export const periodAverageSchema = z.object({
  from: foodDaySchema,
  to: foodDaySchema,
  days_with_food: z.int(),
  average: nutrientsSchema.describe(
    'The mean of the days that count. View day: the totals of the day.',
  ),
  days_used: z
    .record(z.string(), z.int().nonnegative())
    .describe('For each nutrient: the number of days in its average.'),
  incomplete: z
    .array(z.object({nutrient: z.string(), days: z.array(foodDaySchema)}))
    .describe('Days with missing values for a nutrient.'),
  water_ml: z
    .number()
    .nullable()
    .describe('The mean of the water days that count.'),
  days_with_water: z.int(),
});

/** Schema of: get log output. */
export const getLogOutputSchema = z.object({
  from: foodDaySchema,
  to: foodDaySchema,
  entries: z.array(logEntrySchema).describe('By day, then meal, then time.'),
  water: z.array(waterEntrySchema),
  days: z
    .array(logDaySchema)
    .describe('Full day totals. A filter does not change them.'),
  averages: z.array(periodAverageSchema),
  next_cursor: z.string().nullable(),
});

/** Type of: log entry. */
export type LogEntry = z.infer<typeof logEntrySchema>;
/** Type of: water entry. */
export type WaterEntry = z.infer<typeof waterEntrySchema>;
/** Type of: goal metric. */
export type GoalMetric = (typeof GOAL_METRICS)[number];
/** Type of: goal. */
export type Goal = z.infer<typeof goalSchema>;
/** Type of: goal kind. */
export type GoalKind = (typeof GOAL_KINDS)[number];
/** Type of: day status. */
export type DayStatus = (typeof DAY_STATUSES)[number];
/** Type of: set day input. */
export type SetDayInput = z.infer<typeof setDayInputSchema>;
/** Type of: set day output. */
export type SetDayOutput = z.infer<typeof setDayOutputSchema>;
/** Type of: set goal input. */
export type SetGoalInput = z.infer<typeof setGoalInputSchema>;
/** Type of: set goal output. */
export type SetGoalOutput = z.infer<typeof setGoalOutputSchema>;
/** Type of: day summary. */
export type DaySummary = z.infer<typeof daySummarySchema>;
/** Type of: meal subtotal. */
export type MealSubtotal = z.infer<typeof mealSubtotalSchema>;
/** Type of: log day. */
export type LogDay = z.infer<typeof logDaySchema>;
/** Type of: assumed. */
export type Assumed = z.infer<typeof assumedSchema>;
/** Type of: log changes. */
export type LogChanges = z.infer<typeof logChangesSchema>;
/** Type of: log item. */
export type LogItem = z.infer<typeof logItemSchema>;
/** Type of: log food input. */
export type LogFoodInput = z.infer<typeof logFoodInputSchema>;
/** Type of: log food output. */
export type LogFoodOutput = z.infer<typeof logFoodOutputSchema>;
/** Type of: log water input. */
export type LogWaterInput = z.infer<typeof logWaterInputSchema>;
/** Type of: log water output. */
export type LogWaterOutput = z.infer<typeof logWaterOutputSchema>;
/** Type of: update entry input. */
export type UpdateEntryInput = z.infer<typeof updateEntryInputSchema>;
/** Type of: update entry output. */
export type UpdateEntryOutput = z.infer<typeof updateEntryOutputSchema>;
/** Type of: copy entries input. */
export type CopyEntriesInput = z.infer<typeof copyEntriesInputSchema>;
/** Type of: copy entries output. */
export type CopyEntriesOutput = z.infer<typeof copyEntriesOutputSchema>;
/** Type of: get log input. */
export type GetLogInput = z.infer<typeof getLogInputSchema>;
/** Type of: period average. */
export type PeriodAverage = z.infer<typeof periodAverageSchema>;
/** Type of: get log output. */
export type GetLogOutput = z.infer<typeof getLogOutputSchema>;
