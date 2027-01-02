/** @fileoverview Metrics of a period: input and output of `get_metrics`. */
import {z} from 'zod';
import {foodDaySchema, foodKeySchema} from './common.ts';
import {GOAL_KINDS} from './log.ts';

/** Values of: the groups of `group_by`. */
export const GROUP_BY = [
  'day',
  'week',
  'month',
  'weekday',
  'meal',
  'food',
] as const;

/** Why a day of the period does not count for the nutrients. */
export const LEFT_OUT_REASONS = [
  'future',
  'today',
  'incomplete',
  'no_food',
] as const;

const NAMES_ERROR =
  'Send nutrient names with their unit, for example kcal,iron_mg.';
const COUNT_ERROR = 'Send 1 to 12 nutrient names, for example kcal,iron_mg.';

/** `kcal`, `water_ml`, or a nutrient key with its unit, for example iron_mg. */
export const metricNameSchema = z
  .string({error: NAMES_ERROR})
  .max(40, {error: NAMES_ERROR})
  .regex(/^(kcal|[a-z0-9_]+_(g|mg|ug|ml))$/, {error: NAMES_ERROR});

/** Schema of: get metrics input. */
export const getMetricsInputSchema = z.object({
  from: foodDaySchema
    .optional()
    .describe('Default: 7 days that end on to. At most 366 days.'),
  to: foodDaySchema.optional().describe('Default: yesterday.'),
  nutrients: z
    .array(metricNameSchema, {error: NAMES_ERROR})
    .min(1, {error: COUNT_ERROR})
    .max(12, {error: COUNT_ERROR})
    .optional()
    .describe(
      'For example protein_g or iron_mg. Default: main nutrients, water, goals.',
    ),
  group_by: z
    .enum(GROUP_BY)
    .optional()
    .describe('At most 62 groups. food: one nutrient, not water_ml.'),
  compare: z
    .enum(['previous'])
    .optional()
    .describe('As many days before from. Not with group_by.'),
  limit: z
    .int()
    .min(1)
    .max(62)
    .default(10)
    .describe('With food: the number of foods.'),
});

const days = z.int().nonnegative();
const value = z.number().nullable();
const firstDay = foodDaySchema.nullable();

/**
 * The results of one stored goal in the period. A minimum or maximum has `met`
 * and `not_met`. A range or target has `below`, `within` and `above`.
 */
export const goalResultSchema = z.object({
  kind: z.enum(GOAL_KINDS),
  amount: z.number().describe('For a range, the minimum.'),
  amount_max: z.number().nullable().describe('Only for a range.'),
  tolerance_percent: z
    .number()
    .nullable()
    .describe('Only for a target: within is amount plus or minus this.'),
  start_date: foodDaySchema,
  days: days.describe('Days that this goal judged.'),
  met: days.optional(),
  not_met: days.optional(),
  below: days.optional(),
  within: days.optional(),
  above: days.optional(),
  not_certain: days.describe('The missing values can change the result.'),
});

/** The change from the period before. */
export const comparisonSchema = z.object({
  days_used: days.describe('Of the period before.'),
  mean: value.describe('Of the period before.'),
  change: value.describe('This mean minus the mean before.'),
  too_few_days: z
    .boolean()
    .describe('One of the two periods has days_used below 14.'),
});

/** The figures of one nutrient over the period. */
export const nutrientMetricsSchema = z.object({
  nutrient: metricNameSchema,
  days_used: days,
  mean: value,
  median: value,
  sd: value.describe('Standard deviation. null below 2 days.'),
  at_least: value.describe(
    'Known sum divided by all days that count. A true minimum.',
  ),
  energy_percent: value
    .optional()
    .describe('Only for protein, carbs, fat and saturated fat.'),
  per_1000_kcal: value.optional().describe('Only for fibre.'),
  goals: z.array(goalResultSchema),
  previous: comparisonSchema.optional().describe('Only with compare.'),
});

/** One group of `group_by`, other than food. */
export const metricGroupSchema = z.object({
  key: z
    .string()
    .describe(
      'A day, the Monday of a week, a month (YYYY-MM), a weekday or a meal.',
    ),
  days: days.describe('Days with food that count in this group.'),
  values: z.record(z.string(), z.object({mean: value, days_used: days})),
});

const incompleteEntries = days.describe(
  'Entries without a value, or with only a minimum.',
);

/** The foods that give one nutrient. */
export const foodBreakdownSchema = z.object({
  nutrient: metricNameSchema,
  known_total: value.describe('Sum of the known values in the period.'),
  entries_without_value: incompleteEntries,
  food_count: days.describe('All foods, also those above the limit.'),
  foods: z.array(
    z.object({
      food_key: foodKeySchema.nullable(),
      name: z.string(),
      amount: value.describe('Sum of the known values of this food.'),
      share: value.describe('Percent of known_total.'),
      entries: days,
      entries_without_value: incompleteEntries,
    }),
  ),
});

/** Schema of: get metrics output. */
export const getMetricsOutputSchema = z.object({
  from: foodDaySchema,
  to: foodDaySchema,
  log_start: z
    .object({food: firstDay, water: firstDay})
    .describe('First day with an entry, in the whole log.'),
  days: z.object({
    in_period: days,
    counted: days.describe('Days that count for the nutrients.'),
    water_counted: days,
    left_out: z.array(
      z.object({
        reason: z.enum(LEFT_OUT_REASONS),
        food_days: z.array(foodDaySchema),
      }),
    ),
    check_days: z
      .array(foodDaySchema)
      .describe('Days with one meal and no status. They count.'),
  }),
  previous: z
    .object({from: foodDaySchema, to: foodDaySchema})
    .nullable()
    .describe('The period before, with compare.'),
  nutrients: z.array(nutrientMetricsSchema).describe('Empty with group_by.'),
  groups: z.array(metricGroupSchema),
  foods: foodBreakdownSchema.nullable().describe('Only with group_by food.'),
});

/** Type of: group by. */
export type GroupBy = (typeof GROUP_BY)[number];
/** Type of: left out reason. */
export type LeftOutReason = (typeof LEFT_OUT_REASONS)[number];
/** Type of: metric name. */
export type MetricName = z.infer<typeof metricNameSchema>;
/** Type of: get metrics input. */
export type GetMetricsInput = z.infer<typeof getMetricsInputSchema>;
/** Type of: goal result. */
export type GoalResult = z.infer<typeof goalResultSchema>;
/** Type of: comparison. */
export type Comparison = z.infer<typeof comparisonSchema>;
/** Type of: nutrient metrics. */
export type NutrientMetrics = z.infer<typeof nutrientMetricsSchema>;
/** Type of: metric group. */
export type MetricGroup = z.infer<typeof metricGroupSchema>;
/** Type of: food breakdown. */
export type FoodBreakdown = z.infer<typeof foodBreakdownSchema>;
/** Type of: get metrics output. */
export type GetMetricsOutput = z.infer<typeof getMetricsOutputSchema>;
