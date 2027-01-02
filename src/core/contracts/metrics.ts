/** @fileoverview The metrics of a period. */
import type {GetMetricsInput, GetMetricsOutput} from '../../schemas/metrics.ts';

/**
 * Joins the functions of `../metrics/types.ts`. It reads only.
 *
 * - `to` is yesterday by default, and `from` gives 7 days that end on `to`.
 *   It refuses more than 366 days.
 * - Without `nutrients`, it uses `NUTRIENT_KEYS`, `water_ml` and each metric
 *   with a goal in the period.
 * - It reads the goals one time.
 * - `log_start` is the first day of the whole log with an entry that is not
 *   deleted, for food and for water. The period does not change it.
 * - With `group_by`, `nutrients` is empty. Each group has only `mean` and
 *   `days_used`. With more than 62 groups, the error names week and month.
 * - `group_by` food takes exactly one nutrient, not water. `compare` does not
 *   work with `group_by`.
 */
export interface MetricsService {
  read(input: GetMetricsInput): GetMetricsOutput;
}
