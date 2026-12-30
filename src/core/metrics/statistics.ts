/** @fileoverview Mean, median, spread and change. Owner: L3. */
import type {ComparePeriods, DayValue, DescribeValues} from './types.ts';
import {round3} from './values.ts';

/** With fewer days that count, a period is too short for a comparison. */
const MIN_COMPARE_DAYS = 14;

function sum(numbers: readonly number[]): number {
  return numbers.reduce((total, value) => total + value, 0);
}

/** The middle value of a list in ascending order that is not empty. */
function middle(sorted: readonly number[]): number {
  const half = Math.floor(sorted.length / 2);
  const upper = sorted[half] ?? 0;
  if (sorted.length % 2 === 1) return upper;
  return ((sorted[half - 1] ?? 0) + upper) / 2;
}

/** The sample standard deviation of two or more values. */
function deviation(numbers: readonly number[]): number {
  const mean = sum(numbers) / numbers.length;
  const squares = sum(numbers.map(value => (value - mean) ** 2));
  return Math.sqrt(squares / (numbers.length - 1));
}

/**
 * True if a value is a known amount, also 0. A fast day and a water day have no
 * entries, and their amount is known.
 */
function isKnown(value: DayValue): boolean {
  return value.entries === 0 || value.entries > value.missing;
}

/** See `DescribeValues`. */
export const describeValues: DescribeValues = values => {
  const used = values.filter(v => v.counts).map(v => v.known);
  const count = used.length;
  return {
    days_used: count,
    mean: count === 0 ? null : round3(sum(used) / count),
    median: count === 0 ? null : round3(middle(used.toSorted((a, b) => a - b))),
    sd: count < 2 ? null : round3(deviation(used)),
    at_least: values.some(isKnown)
      ? round3(sum(values.map(v => v.known)) / values.length)
      : null,
  };
};

/** See `ComparePeriods`. `change` is the difference of the two shown means. */
export const comparePeriods: ComparePeriods = (current, previous) => ({
  days_used: previous.days_used,
  mean: previous.mean,
  change:
    current.mean === null || previous.mean === null
      ? null
      : round3(current.mean - previous.mean),
  too_few_days:
    current.days_used < MIN_COMPARE_DAYS ||
    previous.days_used < MIN_COMPARE_DAYS,
});
