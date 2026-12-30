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
  /**
   * Stores a status, or removes it with `null`. It throws `CrumbError` for a
   * future day, `fast` on a day with food and `complete` on a day without
   * food. The message tells the client what to send.
   */
  set(foodDay: string, status: DayStatus | null): void;
}
