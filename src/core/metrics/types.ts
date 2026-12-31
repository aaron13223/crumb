/**
 * @fileoverview The contract of the metrics functions. `get_metrics` and the
 * week and month views of `get_log` use the same functions, so they give the
 * same mean.
 *
 * The flow of data:
 * 1. The caller loads a `DayData` for each food day with data. Statuses come
 *    from `DayStatusService` (`../contracts/days.ts`).
 * 2. `SelectDays` chooses the days that count.
 * 3. `GroupDays` splits the selection. This step is only for `group_by`.
 * 4. `NutrientDays` gives one `DayValue` for each day and nutrient.
 * 5. `DescribeValues`, `ComparePeriods`, `EnergyPercent`, `PerThousandKcal`
 *    and `JudgeGoals` calculate the figures from `DayValue` lists.
 *
 * The implementations:
 * - `DayStatusService` (`../days/`) and `setDay` (`../flow/set_day.ts`)
 * - `selectDays` (`day_selection.ts`), `nutrientDays` (`coverage.ts`)
 * - `describeValues`, `comparePeriods` (`statistics.ts`),
 *   `energyPercent`, `perThousandKcal` (`energy.ts`)
 * - `judgeGoals` (`goal_results.ts`)
 * - `getGoals` (`../flow/goals.ts`) and the goal service
 * - `groupDays` (`groups.ts`), `topFoods` (`top_foods.ts`)
 * - `MetricsService` (`metrics_service.ts`)
 * - the week and month views of `get_log` (`../history/`), with the same functions
 *
 * All functions here are pure. Only the services read the database. The
 * shared helpers `entryValue` and `round3` are in `values.ts`, and the date
 * helpers are in `../day/calendar.ts`.
 *
 * Unknown values: `null` means not known and is never 0. A figure with no
 * data is `null`. A fasting day without food has real zeros.
 *
 * Rounding: `NutrientDays` rounds the sum of each day with `round3`, so that
 * float errors do not change a goal result. Each later function calculates
 * with these sums and rounds only its own results, one time, with `round3`.
 */
import type {
  DayStatus,
  Goal,
  GoalMetric,
  LogEntry,
  SetGoalOutput,
} from '../../schemas/log.ts';
import type {
  Comparison,
  FoodBreakdown,
  GoalResult,
  GroupBy,
  LeftOutReason,
  MetricName,
} from '../../schemas/metrics.ts';
import type {CrumbDeps} from '../flow/flow_types.ts';

/** One food day with its data. */
export interface DayData {
  readonly food_day: string;
  /**
   * The status that applies, as `DayStatusService` gives it. It is never
   * `fast` on a day with food, or `complete` on a day without food.
   */
  readonly status: DayStatus | null;
  /** The entries that are not deleted, in any order. */
  readonly entries: readonly LogEntry[];
  /** The sum of the water that is not deleted. `null` = no water in the log. */
  readonly water_ml: number | null;
}

/** A range of food days, with both ends. */
export interface Period {
  readonly from: string;
  readonly to: string;
}

/** A day of the period that does not count for the nutrients. */
export interface LeftOutDay {
  readonly food_day: string;
  /**
   * If more than one reason applies, the first of these wins: `future`,
   * `today`, `incomplete`, `no_food`.
   */
  readonly reason: LeftOutReason;
}

/** The days of a period that count. All lists are in date order. */
export interface DaySelection {
  /**
   * Days that count for the nutrients: before today, not `incomplete`, and
   * with food or with the status `fast`. A fast day has no entries.
   */
  readonly food_days: readonly DayData[];
  /**
   * Days that count for water: before today, not `incomplete`, and with water
   * in the log. Food is not necessary.
   */
  readonly water_days: readonly DayData[];
  /** Each day from `from` to `to` that is not in `food_days`. */
  readonly left_out: readonly LeftOutDay[];
  /** Days in `food_days` with no status and entries of only one meal. */
  readonly check_days: readonly string[];
}

/**
 * `days` has the data of the period. A day without data can be absent. Days
 * outside the period are ignored. `today` is the food day of now.
 */
export type SelectDays = (
  period: Period,
  today: string,
  days: readonly DayData[],
) => DaySelection;

/** One nutrient on one day that counts. */
export interface DayValue {
  readonly food_day: string;
  /** The sum of the known values. 0 when there is none. */
  readonly known: number;
  /** The number of entries. 0 on a fast day. For water, always 0. */
  readonly entries: number;
  /**
   * The number of entries without a value, or with only a minimum. For water,
   * always 0.
   */
  readonly missing: number;
  /**
   * True if `known` is an amount, also 0 or only a minimum. False if no entry
   * has a value. A fast day and a water day are always true.
   */
  readonly has_value: boolean;
  /**
   * True if the day is complete enough for the mean of this nutrient. The
   * rules of "Which values count" decide it. A fast day and a water day are
   * always true.
   */
  readonly counts: boolean;
}

/**
 * Gives one `DayValue` for each day of `food_days`, or of `water_days` for
 * `water_ml`. It also gives the days where `counts` is false, because
 * `at_least` and the goal results use them.
 */
export type NutrientDays = (
  selection: Pick<DaySelection, 'food_days' | 'water_days'>,
  nutrient: MetricName,
) => DayValue[];

/** The figures of one `DayValue` list. */
export interface Statistics {
  /** The number of values where `counts` is true. */
  readonly days_used: number;
  /** Over the values where `counts` is true. `null` if there is none. */
  readonly mean: number | null;
  /** Over the same values as `mean`. */
  readonly median: number | null;
  /** Sample standard deviation of the same values. `null` below 2 days. */
  readonly sd: number | null;
  /**
   * The sum of all `known` divided by the number of all values, also those
   * that do not count. `null` if the list is empty, or if no day has an entry
   * with a value and no day is a fast or water day.
   */
  readonly at_least: number | null;
}

/** Calculates the figures of one `DayValue` list. */
export type DescribeValues = (values: readonly DayValue[]) => Statistics;

/**
 * The change from the period before. `change` is `null` if a mean is `null`.
 * `too_few_days` is true if one `days_used` is below 14.
 */
export type ComparePeriods = (
  current: Statistics,
  previous: Statistics,
) => Comparison;

/**
 * The percent of the logged kcal that is from `nutrient`: 4 kcal per g of
 * `protein_g` and `carbs_g`, 9 per g of `fat_g` and `saturated_fat_g`. It
 * uses only the days where `counts` is true in both lists. It divides the sum
 * of the energy by the sum of the kcal. It gives `null` for a different
 * nutrient, with no such day, or with 0 kcal.
 */
export type EnergyPercent = (
  nutrient: MetricName,
  values: readonly DayValue[],
  kcal: readonly DayValue[],
) => number | null;

/** Fibre per 1000 kcal, with the same day rules as `EnergyPercent`. */
export type PerThousandKcal = (
  fibre: readonly DayValue[],
  kcal: readonly DayValue[],
) => number | null;

/** How far from a target a day can be and stay within, in percent. */
export const TARGET_TOLERANCE_PERCENT = 15;

/**
 * Judges each value against the goal of its day. `goals` is all stored goals
 * (`GoalService.list()`), also ended ones and other metrics. The goal of a day
 * is the row of `metric` with the newest `start_date` on or before it. There
 * is no goal if that row has `amount` null.
 *
 * It judges each day of `values` with a goal, also a day where `counts` is
 * false, because the known values can be sufficient. Limits are part of the
 * range. A day is `not_certain` only if its missing values can change the
 * result. A water day without water is not in `values`.
 *
 * It gives one result for each goal row that judged a day, by `start_date`.
 */
export type JudgeGoals = (
  metric: GoalMetric,
  values: readonly DayValue[],
  goals: readonly Goal[],
) => GoalResult[];

/** The groups of days. `food` is not a group of days: see `TopFoods`. */
export type DayGroupBy = Exclude<GroupBy, 'food'>;

/** A part of a selection, ready for `NutrientDays`. */
export interface DayGroup {
  /**
   * A day, the Monday of a week, a month `YYYY-MM`, a weekday (`monday` to
   * `sunday`) or a meal.
   */
  readonly key: string;
  readonly food_days: readonly DayData[];
  readonly water_days: readonly DayData[];
}

/**
 * Splits the selected days. It gives only groups with a day: dates in date
 * order, weekdays from Monday, and meals in the order of `MEALS`. For `meal`,
 * a group has the days with that meal, each with only the entries of that
 * meal, and no water days. The caller limits the number of groups.
 */
export type GroupDays = (
  groupBy: DayGroupBy,
  selection: Pick<DaySelection, 'food_days' | 'water_days'>,
) => DayGroup[];

/**
 * The foods that give a nutrient, from the entries of `foodDays`. Entries with
 * the same `food_key` are one food. Without a key, the name joins them. The
 * largest `amount` is first and unknown amounts are last. `limit` cuts only
 * the list: `known_total` and `food_count` are for all foods.
 */
export type TopFoods = (
  nutrient: MetricName,
  foodDays: readonly DayData[],
  limit: number,
) => FoodBreakdown;

/**
 * The goals of today and all stored goals. An empty `set_goal` call and
 * `GET /api/goals` give this.
 */
export type ListGoals = (
  deps: Pick<CrumbDeps, 'goals' | 'rules'>,
) => SetGoalOutput;
