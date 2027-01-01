/** @fileoverview Meal subtotal blocks for one food day. */
import {MEALS} from '../../schemas/common.ts';
import type {Meal} from '../../schemas/common.ts';
import type {LogEntry, MealSubtotal} from '../../schemas/log.ts';
import {compareText, compareTimes} from '../log/log_rows.ts';
import {sumNutrients} from '../nutrition/nutrients.ts';

interface TimedEntry {
  readonly entry: LogEntry;
  readonly eatenAt: string;
  readonly instant: number;
}

interface RawBlock {
  readonly meal: Meal;
  readonly entries: readonly LogEntry[];
  readonly first: TimedEntry | null;
  readonly last: TimedEntry | null;
}

interface TimedBlock extends RawBlock {
  readonly first: TimedEntry;
  readonly last: TimedEntry;
}

function mealOrder(meal: Meal): number {
  return MEALS.indexOf(meal);
}

function compareTimedEntries(a: TimedEntry, b: TimedEntry): number {
  const instant = a.instant - b.instant;
  if (instant !== 0) return instant;
  const meal = mealOrder(a.entry.meal) - mealOrder(b.entry.meal);
  if (meal !== 0) return meal;
  const created = compareTimes(a.entry.created_at, b.entry.created_at);
  if (created !== 0) return created;
  return compareText(a.entry.id, b.entry.id);
}

function compareTimedBlocks(a: TimedBlock, b: TimedBlock): number {
  const instant = a.first.instant - b.first.instant;
  if (instant !== 0) return instant;
  const meal = mealOrder(a.meal) - mealOrder(b.meal);
  if (meal !== 0) return meal;
  const created = compareTimes(
    a.first.entry.created_at,
    b.first.entry.created_at,
  );
  if (created !== 0) return created;
  return compareText(a.first.entry.id, b.first.entry.id);
}

function makeTimedBlock(
  meal: Meal,
  items: readonly TimedEntry[],
): TimedBlock | null {
  let first: TimedEntry | undefined;
  let last: TimedEntry | undefined;
  const entries: LogEntry[] = [];
  for (const item of items) {
    if (first === undefined) first = item;
    last = item;
    entries.push(item.entry);
  }
  if (first === undefined || last === undefined) return null;
  return {meal, entries, first, last};
}

function timedBlocksFor(timed: readonly TimedEntry[]): TimedBlock[] {
  const byMeal = new Map<Meal, TimedEntry[]>();
  const blocks: TimedBlock[] = [];
  let snackRun: TimedEntry[] = [];

  const closeSnackRun = (): void => {
    if (snackRun.length === 0) return;
    const block = makeTimedBlock('snack', snackRun);
    if (block !== null) blocks.push(block);
    snackRun = [];
  };

  for (const item of timed) {
    if (item.entry.meal === 'snack') {
      snackRun.push(item);
      continue;
    }
    closeSnackRun();
    const list = byMeal.get(item.entry.meal) ?? [];
    list.push(item);
    byMeal.set(item.entry.meal, list);
  }
  closeSnackRun();

  for (const meal of MEALS) {
    if (meal === 'snack') continue;
    const list = byMeal.get(meal);
    if (list === undefined) continue;
    const block = makeTimedBlock(meal, list);
    if (block !== null) blocks.push(block);
  }
  blocks.sort(compareTimedBlocks);
  return blocks;
}

function untimedBlocksFor(
  untimedByMeal: ReadonlyMap<Meal, LogEntry[]>,
): RawBlock[] {
  const blocks: RawBlock[] = [];
  for (const meal of MEALS) {
    const entries = untimedByMeal.get(meal);
    if (entries === undefined || entries.length === 0) continue;
    blocks.push({meal, entries, first: null, last: null});
  }
  return blocks;
}

function anchorOf(timed: readonly TimedBlock[], meal: Meal): number {
  let anchor = -1;
  const limit = mealOrder(meal);
  for (let index = 0; index < timed.length; index++) {
    const block = timed[index];
    if (block !== undefined && mealOrder(block.meal) <= limit) anchor = index;
  }
  return anchor;
}

function mergeBlocks(
  timed: readonly TimedBlock[],
  untimed: readonly RawBlock[],
): RawBlock[] {
  const after = (index: number): RawBlock[] =>
    untimed.filter(block => anchorOf(timed, block.meal) === index);
  return [
    ...after(-1),
    ...timed.flatMap((block, index) => [block, ...after(index)]),
  ];
}

function toSubtotal(block: RawBlock): MealSubtotal {
  // A usual time gives the position of a block, but it is not a known time.
  const known = block.entries.filter(entry => !entry.time_assumed);
  return {
    meal: block.meal,
    entry_count: block.entries.length,
    total: sumNutrients(
      block.entries.map(entry => ({
        name: entry.name,
        nutrients: entry.nutrients,
      })),
    ),
    first_eaten_at: block.first === null ? null : (known[0]?.eaten_at ?? null),
    last_eaten_at:
      block.last === null ? null : (known.at(-1)?.eaten_at ?? null),
  };
}

/**
 * Builds the meal subtotal blocks of one food day.
 *
 * The function sorts timed blocks by the real instant of the first entry.
 * For an untimed block, the function finds the last timed block of the same
 * meal or an earlier meal. The untimed block goes after that block.
 * Untimed blocks follow the order of `MEALS`.
 * Ties keep the order of `MEALS`, then the creation time and the ID.
 */
export function mealSubtotals(entries: readonly LogEntry[]): MealSubtotal[] {
  const timed: TimedEntry[] = [];
  const untimedByMeal = new Map<Meal, LogEntry[]>();

  for (const entry of entries) {
    const eatenAt = entry.eaten_at;
    if (eatenAt !== null) {
      const instant = Date.parse(eatenAt);
      if (Number.isFinite(instant)) {
        timed.push({entry, eatenAt, instant});
        continue;
      }
    }
    const list = untimedByMeal.get(entry.meal) ?? [];
    list.push(entry);
    untimedByMeal.set(entry.meal, list);
  }

  timed.sort(compareTimedEntries);
  const timedBlocks = timedBlocksFor(timed);
  const untimedBlocks = untimedBlocksFor(untimedByMeal);
  return mergeBlocks(timedBlocks, untimedBlocks).map(toSubtotal);
}
