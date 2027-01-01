/** @fileoverview Day summaries, ranges and averages over the food and water logs. */
import type Database from 'better-sqlite3';
import {MEALS} from '../../schemas/common.ts';
import type {Meal} from '../../schemas/common.ts';
import type {
  DayStatus,
  DaySummary,
  GetLogInput,
  GetLogOutput,
  LogDay,
  LogEntry,
  WaterEntry,
} from '../../schemas/log.ts';
import type {DayStatusService} from '../contracts/days.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {DayRules, GoalService, HistoryService} from '../contracts/log.ts';
import {addDays, dayCount} from '../day/calendar.ts';
import type {DayData} from '../metrics/types.ts';
import {round3} from '../metrics/values.ts';
import {sumNutrients} from '../nutrition/nutrients.ts';
import {
  LOG_SELECT,
  compareLogRows,
  compareOrderKeys,
  compareText,
  compareTimes,
  orderKeyOf,
  toLogEntry,
} from '../log/log_rows.ts';
import type {LogRow, OrderKey} from '../log/log_rows.ts';
import {normalizeText} from '../text/normalize.ts';
import {mealSubtotals} from './meal_subtotals.ts';
import {dayAverage, periodAverages} from './period_averages.ts';

const UNDERSCORE_TOKEN = 'qzxjunderscoreqzxj';

interface WaterRow {
  readonly seq: number;
  readonly id: string;
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly ml: number;
  readonly exact_words: string | null;
  readonly time_assumed: number;
  readonly version: number;
  readonly deleted_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface FoodQuery {
  readonly meal?: Meal;
  readonly foodKey?: string;
  readonly includeDeleted?: boolean;
}

const WATER_COLUMNS = [
  'id',
  'food_day',
  'eaten_at',
  'ml',
  'exact_words',
  'time_assumed',
  'version',
  'deleted_at',
  'created_at',
  'updated_at',
].join(', ');

const WATER_SELECT = `rowid AS seq, ${WATER_COLUMNS}`;

function compareWaterRows(a: WaterRow, b: WaterRow): number {
  const day = compareText(a.food_day, b.food_day);
  if (day !== 0) return day;
  const time = compareTimes(a.eaten_at, b.eaten_at);
  if (time !== 0) return time;
  const created = compareTimes(a.created_at, b.created_at);
  if (created !== 0) return created;
  return a.seq - b.seq;
}

function isValidDay(day: string): boolean {
  // addDays with 0 days gives the real date, so 30 February does not stay.
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(`${day}T00:00:00.000Z`)) &&
    addDays(day, 0) === day
  );
}

function searchForm(text: string): string {
  // normalizeText drops punctuation, so protect underscores that must match literally.
  return normalizeText(text.replaceAll('_', ` ${UNDERSCORE_TOKEN} `));
}

function matchesSearch(entry: LogEntry, needle: string): boolean {
  if (needle === '') return false;
  if (searchForm(entry.name).includes(needle)) return true;
  return (
    entry.exact_words !== null && searchForm(entry.exact_words).includes(needle)
  );
}

function encodeCursor(row: LogRow): string {
  const payload = JSON.stringify({
    v: 1,
    food_day: row.food_day,
    meal: row.meal,
    eaten_at: row.eaten_at,
    created_at: row.created_at,
    seq: row.seq,
  });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

function badCursor(): CrumbError {
  return new CrumbError(
    'invalid_input',
    'The cursor is not valid. Use next_cursor from the previous page.',
  );
}

function decodeCursor(cursor: string): OrderKey {
  const bytes = Buffer.from(cursor, 'base64url');
  if (bytes.toString('base64url') !== cursor) throw badCursor();
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw badCursor();
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badCursor();
  }
  const record = value as Record<string, unknown>;
  const foodDay = record['food_day'];
  const meal = record['meal'];
  const eatenAt = record['eaten_at'];
  const createdAt = record['created_at'];
  const seq = record['seq'];
  if (
    record['v'] !== 1 ||
    typeof foodDay !== 'string' ||
    !isValidDay(foodDay) ||
    typeof meal !== 'string' ||
    !(MEALS as readonly string[]).includes(meal) ||
    !(
      eatenAt === null ||
      (typeof eatenAt === 'string' && Number.isFinite(Date.parse(eatenAt)))
    ) ||
    typeof createdAt !== 'string' ||
    !Number.isFinite(Date.parse(createdAt)) ||
    typeof seq !== 'number' ||
    !Number.isInteger(seq)
  ) {
    throw badCursor();
  }
  return {
    food_day: foodDay,
    meal: meal as Meal,
    eaten_at: eatenAt,
    created_at: createdAt,
    seq,
  };
}

function toWaterEntry(row: WaterRow): WaterEntry {
  return {
    id: row.id,
    food_day: row.food_day,
    eaten_at: row.eaten_at,
    ml: row.ml,
    exact_words: row.exact_words,
    time_assumed: row.time_assumed !== 0,
    version: row.version,
    deleted: row.deleted_at !== null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** Reads days, ranges and averages from `main.db`. */
export class SqliteHistoryService implements HistoryService {
  private readonly db: Database.Database;
  private readonly goals: GoalService;
  private readonly rules: DayRules;
  private readonly days: DayStatusService;

  constructor(options: {
    db: Database.Database;
    goals: GoalService;
    rules: DayRules;
    days: DayStatusService;
  }) {
    this.db = options.db;
    this.goals = options.goals;
    this.rules = options.rules;
    this.days = options.days;
  }

  day(foodDay: string): DaySummary {
    const entries = this.liveFoodRows(foodDay, foodDay)
      .sort(compareLogRows)
      .map(toLogEntry);
    return this.summaryOf(
      foodDay,
      entries,
      this.liveWaterTotal(foodDay),
      this.days.get(foodDay),
      this.days.versions(foodDay, foodDay).get(foodDay) ?? 0,
    );
  }

  private summaryOf(
    foodDay: string,
    entries: readonly LogEntry[],
    waterMl: number | null,
    status: DayStatus | null,
    statusVersion: number,
  ): DaySummary {
    return {
      food_day: foodDay,
      entry_count: entries.length,
      total: sumNutrients(
        entries.map(entry => ({name: entry.name, nutrients: entry.nutrients})),
      ),
      water_ml: waterMl,
      goals: this.goals.forDay(foodDay),
      status,
      status_version: statusVersion,
    };
  }

  private logDayOf(
    foodDay: string,
    entries: readonly LogEntry[],
    waterMl: number | null,
    status: DayStatus | null,
    statusVersion: number,
  ): LogDay {
    return {
      ...this.summaryOf(foodDay, entries, waterMl, status, statusVersion),
      meals: mealSubtotals(entries),
    };
  }

  read(input: GetLogInput): GetLogOutput {
    const from = input.from ?? this.rules.today();
    const to = input.to ?? from;
    this.validateRange(from, to);
    const view = input.view ?? 'entries';
    const filtered =
      input.meal !== undefined ||
      input.food_key !== undefined ||
      input.text !== undefined;
    if (view !== 'entries' && filtered) {
      throw new CrumbError(
        'invalid_input',
        'meal, food_key and text only work with view "entries". Remove them or use view "entries".',
      );
    }
    const cursor =
      input.cursor === undefined ? undefined : decodeCursor(input.cursor);
    if (view === 'entries') return this.readEntries(from, to, input, cursor);
    return this.readAverages(from, to, view);
  }

  private readEntries(
    from: string,
    to: string,
    input: GetLogInput,
    cursor: OrderKey | undefined,
  ): GetLogOutput {
    const includeDeleted = input.include_deleted ?? false;
    const limit = input.limit ?? 100;
    const rows = this.foodRows(from, to, {
      meal: input.meal,
      foodKey: input.food_key,
      includeDeleted,
    });
    let items = rows.map(row => ({row, entry: toLogEntry(row)}));
    if (input.text !== undefined) {
      const needle = searchForm(input.text);
      items = items.filter(item => matchesSearch(item.entry, needle));
    }
    items.sort((a, b) =>
      compareOrderKeys(orderKeyOf(a.row), orderKeyOf(b.row)),
    );
    const remaining =
      cursor === undefined
        ? items
        : items.filter(
            item => compareOrderKeys(orderKeyOf(item.row), cursor) > 0,
          );
    const pageItems = remaining.slice(0, limit);
    const page = pageItems.map(item => item.entry);
    const last = pageItems[pageItems.length - 1];
    const nextCursor =
      remaining.length > limit && last !== undefined
        ? encodeCursor(last.row)
        : null;

    const filtered =
      input.meal !== undefined ||
      input.food_key !== undefined ||
      input.text !== undefined;
    const touchedDays = [...new Set(page.map(entry => entry.food_day))].sort(
      compareText,
    );
    const statuses = this.days.range(from, to);
    const statusVersions = this.days.versions(from, to);
    const daysWithoutFood =
      !filtered && cursor === undefined
        ? this.daysWithoutFood(from, to, statusVersions)
        : [];
    const summaryDays = [...new Set([...touchedDays, ...daysWithoutFood])].sort(
      compareText,
    );
    const foodByDay = new Map<string, LogEntry[]>();
    for (const row of this.liveFoodRowsForDays(summaryDays).sort(
      compareLogRows,
    )) {
      const entry = toLogEntry(row);
      const list = foodByDay.get(entry.food_day) ?? [];
      list.push(entry);
      foodByDay.set(entry.food_day, list);
    }
    const waterRows = this.waterRowsForDays(summaryDays, includeDeleted);
    const liveWaterByDay = new Map<string, number[]>();
    for (const row of waterRows) {
      if (row.deleted_at !== null) continue;
      const list = liveWaterByDay.get(row.food_day) ?? [];
      list.push(row.ml);
      liveWaterByDay.set(row.food_day, list);
    }
    const days: LogDay[] = summaryDays.map(foodDay =>
      this.logDayOf(
        foodDay,
        foodByDay.get(foodDay) ?? [],
        this.waterTotal(liveWaterByDay.get(foodDay)),
        statuses.get(foodDay) ?? null,
        statusVersions.get(foodDay) ?? 0,
      ),
    );

    const waterDays = new Set(touchedDays);
    if (cursor !== undefined) waterDays.delete(cursor.food_day);
    if (!filtered && cursor === undefined) {
      for (const day of daysWithoutFood) waterDays.add(day);
    }
    const water = waterRows
      .filter(
        row =>
          waterDays.has(row.food_day) &&
          (includeDeleted || row.deleted_at === null),
      )
      .sort(compareWaterRows)
      .map(toWaterEntry);

    return {
      from,
      to,
      entries: page,
      water,
      days,
      averages: [],
      next_cursor: nextCursor,
    };
  }

  private readAverages(
    from: string,
    to: string,
    view: 'day' | 'week' | 'month',
  ): GetLogOutput {
    const foodByDay = new Map<string, LogEntry[]>();
    for (const row of this.liveFoodRows(from, to).sort(compareLogRows)) {
      const entry = toLogEntry(row);
      const list = foodByDay.get(entry.food_day) ?? [];
      list.push(entry);
      foodByDay.set(entry.food_day, list);
    }

    const waterByDay = new Map<string, number[]>();
    for (const row of this.db
      .prepare(
        `SELECT ${WATER_SELECT} FROM water_entries
         WHERE food_day >= ? AND food_day <= ? AND deleted_at IS NULL`,
      )
      .all(from, to) as WaterRow[]) {
      const list = waterByDay.get(row.food_day) ?? [];
      list.push(row.ml);
      waterByDay.set(row.food_day, list);
    }

    const statuses = this.days.range(from, to);
    const statusVersions = this.days.versions(from, to);
    const dataDays: DayData[] = [
      ...new Set([
        ...foodByDay.keys(),
        ...waterByDay.keys(),
        ...statuses.keys(),
        // A client must see the version of a cleared status.
        ...(view === 'day' ? statusVersions.keys() : []),
      ]),
    ]
      .sort(compareText)
      .map(day => ({
        food_day: day,
        status: statuses.get(day) ?? null,
        entries: foodByDay.get(day) ?? [],
        water_ml: this.waterTotal(waterByDay.get(day)),
      }));

    const days =
      view === 'day'
        ? dataDays.map(day =>
            this.logDayOf(
              day.food_day,
              day.entries,
              day.water_ml,
              day.status,
              statusVersions.get(day.food_day) ?? 0,
            ),
          )
        : [];
    return {
      from,
      to,
      entries: [],
      water: [],
      days,
      averages:
        view === 'day'
          ? days.map(dayAverage)
          : periodAverages({from, to}, view, this.rules.today(), dataDays),
      next_cursor: null,
    };
  }

  private validateRange(from: string, to: string): void {
    if (!isValidDay(from) || !isValidDay(to)) {
      throw new CrumbError(
        'invalid_input',
        'Send from and to as real dates in YYYY-MM-DD form.',
      );
    }
    if (from > to) {
      throw new CrumbError(
        'invalid_input',
        `from (${from}) is after to (${to}). Send from on or before to.`,
      );
    }
    const length = dayCount(from, to);
    if (length > 366) {
      throw new CrumbError(
        'invalid_input',
        `The range is ${length} days. Send at most 366 days.`,
      );
    }
  }

  private liveFoodRows(from: string, to: string): LogRow[] {
    return this.foodRows(from, to, {});
  }

  private foodRows(from: string, to: string, query: FoodQuery): LogRow[] {
    const clauses = ['food_day >= ?', 'food_day <= ?'];
    const params: unknown[] = [from, to];
    if (query.includeDeleted !== true) clauses.push('deleted_at IS NULL');
    if (query.meal !== undefined) {
      clauses.push('meal = ?');
      params.push(query.meal);
    }
    if (query.foodKey !== undefined) {
      clauses.push('food_key = ?');
      params.push(query.foodKey);
    }
    return this.db
      .prepare(
        `SELECT ${LOG_SELECT} FROM log_entries WHERE ${clauses.join(' AND ')}`,
      )
      .all(...params) as LogRow[];
  }

  private liveFoodRowsForDays(days: readonly string[]): LogRow[] {
    if (days.length === 0) return [];
    const placeholders = days.map(() => '?').join(', ');
    return this.db
      .prepare(
        `SELECT ${LOG_SELECT} FROM log_entries
         WHERE food_day IN (${placeholders}) AND deleted_at IS NULL`,
      )
      .all(...days) as LogRow[];
  }

  private waterRowsForDays(
    days: readonly string[],
    includeDeleted: boolean,
  ): WaterRow[] {
    if (days.length === 0) return [];
    const placeholders = days.map(() => '?').join(', ');
    const deletedClause = includeDeleted ? '' : ' AND deleted_at IS NULL';
    return this.db
      .prepare(
        `SELECT ${WATER_SELECT} FROM water_entries
         WHERE food_day IN (${placeholders})${deletedClause}`,
      )
      .all(...days) as WaterRow[];
  }

  private liveWaterTotal(foodDay: string): number | null {
    const rows = this.db
      .prepare(
        'SELECT ml FROM water_entries WHERE food_day = ? AND deleted_at IS NULL',
      )
      .all(foodDay) as Array<{ml: number}>;
    if (rows.length === 0) return null;
    return this.waterTotal(rows.map(row => row.ml));
  }

  private waterTotal(values: readonly number[] | undefined): number | null {
    if (values === undefined || values.length === 0) return null;
    let sum = 0;
    for (const value of values) sum += value;
    return round3(sum);
  }

  /** The days with water or a stored status that have no food. */
  private daysWithoutFood(
    from: string,
    to: string,
    statusVersions: ReadonlyMap<string, number>,
  ): string[] {
    const foodRows = this.db
      .prepare(
        `SELECT DISTINCT food_day FROM log_entries
         WHERE food_day >= ? AND food_day <= ? AND deleted_at IS NULL`,
      )
      .all(from, to) as Array<{food_day: string}>;
    const waterRows = this.db
      .prepare(
        `SELECT DISTINCT food_day FROM water_entries
         WHERE food_day >= ? AND food_day <= ? AND deleted_at IS NULL`,
      )
      .all(from, to) as Array<{food_day: string}>;
    const foodDays = new Set(foodRows.map(row => row.food_day));
    const others = new Set([
      ...waterRows.map(row => row.food_day),
      ...statusVersions.keys(),
    ]);
    return [...others].filter(day => !foodDays.has(day)).sort(compareText);
  }
}
