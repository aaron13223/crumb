/** @fileoverview Small value helpers that all metrics functions share. */
import {NUTRIENT_KEYS} from '../../schemas/common.ts';
import type {NutrientKey} from '../../schemas/common.ts';
import type {LogEntry} from '../../schemas/log.ts';
import type {MetricName} from '../../schemas/metrics.ts';

function isNutrientKey(name: string): name is NutrientKey {
  return (NUTRIENT_KEYS as readonly string[]).includes(name);
}

/**
 * The value of one nutrient of one entry, from its own field or from `micros`.
 * `null` means not known. Water is not a value of an entry.
 */
export function entryValue(
  entry: LogEntry,
  nutrient: MetricName,
): number | null {
  if (isNutrientKey(nutrient)) return entry.nutrients[nutrient];
  return entry.nutrients.micros[nutrient] ?? null;
}

/** Rounds to 3 decimals, the precision of all figures. */
export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
