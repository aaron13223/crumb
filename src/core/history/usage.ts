/** @fileoverview Use counts and latest log times for own foods, recipes and saved meals. */
import type Database from 'better-sqlite3';
import type {ListQuery, Page} from '../contracts/items.ts';
import {KNOWN_EATEN_AT} from '../log/log_rows.ts';

/** The use count and latest log of one item. */
export interface UsageCount {
  readonly times_logged: number;
  readonly last_logged: string | null;
}

/** The stored values of one log entry that decide which entry is newest. */
export interface LatestLog {
  readonly eaten_at: string | null;
  readonly food_day: string;
}

/** The use data and the latest entry of one item. */
export interface UsageDetails extends UsageCount {
  readonly latest: LatestLog | null;
}

/** The fields of a list item that the sort compares. */
export interface ListSortFields {
  readonly id: string;
  readonly name: string;
  readonly created_at: string;
}

/** A list sort order. */
export type ListSort = NonNullable<ListQuery['sort']>;

/** The column of `log_entries` that names the item. Saved meals use `logged_from`. */
export type UsageColumn = 'food_key' | 'logged_from';

interface UsageRow {
  readonly item_key: string;
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly log_group: string | null;
}

interface Accumulator {
  times: number;
  readonly groups: Set<string>;
  latest: LatestLog | null;
  latestInstant: number | null;
}

function emptyDetails(): UsageDetails {
  return {times_logged: 0, last_logged: null, latest: null};
}

function parseInstant(value: string): number | null {
  const instant = Date.parse(value);
  return Number.isNaN(instant) ? null : instant;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareInstants(left: string, right: string): number {
  const leftInstant = parseInstant(left);
  const rightInstant = parseInstant(right);
  if (leftInstant !== null && rightInstant !== null) {
    return leftInstant - rightInstant;
  }
  return compareText(left, right);
}

function compareNames(left: string, right: string): number {
  return compareText(left.toLowerCase(), right.toLowerCase());
}

function compareTie(left: ListSortFields, right: ListSortFields): number {
  const name = compareNames(left.name, right.name);
  if (name !== 0) return name;
  return compareText(left.id, right.id);
}

/**
 * Compare two latest logs. A positive result means that the left log is newer.
 */
function compareLatestValues(
  left: LatestLog,
  leftInstant: number | null,
  right: LatestLog,
  rightInstant: number | null,
): number {
  if (left.eaten_at !== null && right.eaten_at !== null) {
    if (leftInstant !== null && rightInstant !== null) {
      return leftInstant - rightInstant;
    }
    return compareText(left.eaten_at, right.eaten_at);
  }
  if (left.eaten_at === null && right.eaten_at === null) {
    return compareText(left.food_day, right.food_day);
  }
  const day = compareText(left.food_day, right.food_day);
  if (day !== 0) return day;
  return left.eaten_at !== null ? 1 : -1;
}

/**
 * Compare two latest logs. A positive result means that the left log is newer.
 */
export function compareLatestLogs(
  left: LatestLog | null,
  right: LatestLog | null,
): number {
  if (left === null && right === null) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  const leftInstant =
    left.eaten_at === null ? null : parseInstant(left.eaten_at);
  const rightInstant =
    right.eaten_at === null ? null : parseInstant(right.eaten_at);
  return compareLatestValues(left, leftInstant, right, rightInstant);
}

/**
 * Compare two list items for one sort order. A negative result puts the left
 * item first.
 */
export function compareListItems(
  left: ListSortFields,
  right: ListSortFields,
  sort: ListSort,
  leftUsage?: UsageDetails,
  rightUsage?: UsageDetails,
): number {
  if (sort === 'name') return compareTie(left, right);
  if (sort === 'newest') {
    const created = compareInstants(right.created_at, left.created_at);
    return created !== 0 ? created : compareTie(left, right);
  }
  if (sort === 'last_eaten') {
    const latest = compareLatestLogs(
      leftUsage?.latest ?? null,
      rightUsage?.latest ?? null,
    );
    return latest !== 0 ? -latest : compareTie(left, right);
  }
  const count =
    (rightUsage?.times_logged ?? 0) - (leftUsage?.times_logged ?? 0);
  return count !== 0 ? count : compareTie(left, right);
}

function withCounts<T extends UsageCount>(
  item: T,
  usage: UsageCount | undefined,
): T {
  return {
    ...item,
    times_logged: usage?.times_logged ?? 0,
    last_logged: usage?.last_logged ?? null,
  };
}

/** Reads use counts and latest log times from main.db. */
export class SqliteUsage {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  /** Counts for own foods or recipes. */
  forFoods(ids: readonly string[]): Map<string, UsageCount> {
    return this.toCounts(this.detailsForFoods(ids));
  }

  /** Counts for saved meals. */
  forMeals(ids: readonly string[]): Map<string, UsageCount> {
    return this.toCounts(this.detailsForMeals(ids));
  }

  /** Use data for own foods or recipes. The query uses `food_key`. */
  detailsForFoods(ids: readonly string[]): Map<string, UsageDetails> {
    return this.read(ids, 'food_key');
  }

  /** Use data for saved meals. The query uses `logged_from`. */
  detailsForMeals(ids: readonly string[]): Map<string, UsageDetails> {
    return this.read(ids, 'logged_from');
  }

  /** Gives the item its use count and latest log time. */
  withUsage<T extends ListSortFields & UsageCount>(
    item: T,
    column: UsageColumn,
  ): T {
    return withCounts(item, this.read([item.id], column).get(item.id));
  }

  /**
   * Sorts the items, takes one page and gives each item of the page its counts.
   * Without `sort` the order stays. The counts of all items are read only if
   * the sort uses them.
   */
  page<T extends ListSortFields & UsageCount>(
    items: readonly T[],
    query: ListQuery,
    column: UsageColumn,
  ): Page<T> {
    const {sort, offset, limit} = query;
    const all =
      sort === 'last_eaten' || sort === 'most_eaten'
        ? this.read(
            items.map(item => item.id),
            column,
          )
        : null;
    const sorted =
      sort === undefined
        ? items
        : items.toSorted((left, right) =>
            compareListItems(
              left,
              right,
              sort,
              all?.get(left.id),
              all?.get(right.id),
            ),
          );
    const page = sorted.slice(offset, offset + limit);
    const counts =
      all ??
      this.read(
        page.map(item => item.id),
        column,
      );
    return {
      items: page.map(item => withCounts(item, counts.get(item.id))),
      total: items.length,
    };
  }

  private toCounts(
    details: ReadonlyMap<string, UsageDetails>,
  ): Map<string, UsageCount> {
    const result = new Map<string, UsageCount>();
    for (const [id, item] of details) {
      result.set(id, {
        times_logged: item.times_logged,
        last_logged: item.last_logged,
      });
    }
    return result;
  }

  private read(
    ids: readonly string[],
    column: UsageColumn,
  ): Map<string, UsageDetails> {
    const unique = [...new Set(ids)];
    const result = new Map<string, UsageDetails>();
    for (const id of unique) result.set(id, emptyDetails());
    if (unique.length === 0) return result;

    const marks = unique.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT ${column} AS item_key, food_day, ${KNOWN_EATEN_AT}, log_group
         FROM log_entries
         WHERE deleted_at IS NULL AND ${column} IN (${marks})`,
      )
      .all(...unique) as UsageRow[];

    const grouped = new Map<string, Accumulator>();
    for (const row of rows) {
      let item = grouped.get(row.item_key);
      if (item === undefined) {
        item = {
          times: 0,
          groups: new Set<string>(),
          latest: null,
          latestInstant: null,
        };
        grouped.set(row.item_key, item);
      }
      if (row.log_group === null) {
        item.times++;
      } else if (!item.groups.has(row.log_group)) {
        item.groups.add(row.log_group);
        item.times++;
      }
      const latest: LatestLog = {
        eaten_at: row.eaten_at,
        food_day: row.food_day,
      };
      const latestInstant =
        row.eaten_at === null ? null : parseInstant(row.eaten_at);
      if (
        item.latest === null ||
        compareLatestValues(
          latest,
          latestInstant,
          item.latest,
          item.latestInstant,
        ) > 0
      ) {
        item.latest = latest;
        item.latestInstant = latestInstant;
      }
    }

    for (const [id, item] of grouped) {
      result.set(id, {
        times_logged: item.times,
        last_logged:
          item.latest === null
            ? null
            : (item.latest.eaten_at ?? item.latest.food_day),
        latest: item.latest,
      });
    }
    return result;
  }
}
