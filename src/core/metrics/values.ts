/** @fileoverview Small value helpers that all metrics functions share. */
import type {LogEntry} from '../../schemas/log.ts';
import type {MetricName} from '../../schemas/metrics.ts';
import {isIncompleteValue, nutrientValue} from '../nutrition/nutrients.ts';

/**
 * The value of one nutrient of one entry. `null` means not known. Water is not
 * a value of an entry.
 */
export function entryValue(
  entry: LogEntry,
  nutrient: MetricName,
): number | null {
  return nutrientValue(entry.nutrients, nutrient);
}

/** True if the entry has no value for the nutrient, or only a minimum. */
export function isIncomplete(entry: LogEntry, nutrient: MetricName): boolean {
  return isIncompleteValue(entry.nutrients, nutrient);
}

/** Rounds to 3 decimals, the precision of all figures. */
export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
