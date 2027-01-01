/** @fileoverview The status of food days. */
import type {DayStatus} from '../../schemas/log.ts';

/**
 * Stores what the user stated about a food day.
 *
 * The reads give the status that applies, not the stored one. `fast` applies
 * only while the day has no food. `complete` applies only while the day has
 * food. A deleted entry is not food. If the stored status does not apply, the
 * day has no status.
 */
export interface DayStatusService {
  /** `null` = no status. */
  get(foodDay: string): DayStatus | null;
  /** The days from `from` to `to` that have a status. */
  range(from: string, to: string): ReadonlyMap<string, DayStatus>;
  /** The version of each day with a stored status. Absent = version 0. */
  versions(from: string, to: string): ReadonlyMap<string, number>;
  /**
   * Stores a status, or clears it with `null`. Each call adds 1 to the version
   * of the day, and the answer is the new version. It throws `version_conflict`
   * if `version` is not the present one. It also throws `CrumbError` for a
   * future day, `fast` on a day with food and `complete` on a day without
   * food. The message tells the client what to send.
   */
  set(foodDay: string, status: DayStatus | null, version?: number): number;
}
