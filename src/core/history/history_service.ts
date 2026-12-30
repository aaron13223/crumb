/** @fileoverview Day summaries, ranges and averages over the food and water logs. */
import type Database from 'better-sqlite3';
import {MEALS, NUTRIENT_KEYS} from '../../schemas/common.ts';
import type {Meal} from '../../schemas/common.ts';
import type {
  DaySummary,
  GetLogInput,
  GetLogOutput,
  LogDay,
  LogEntry,
  PeriodAverage,
  WaterEntry,
} from '../../schemas/log.ts';
import type {DayStatusService} from '../contracts/days.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {DayRules, GoalService, HistoryService} from '../contracts/log.ts';
import {sumNutrients, unknownNutrients} from '../nutrition/nutrients.ts';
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

const DAY_MS = 24 * 60 * 60 * 1000;
const UNDERSCORE_TOKEN = 'qzxjunderscoreqzxj';

interface WaterRow {
  readonly seq: number;
  readonly id: string;
  readonly food_day: string;
  readonly eaten_at: string | null;
  readonly ml: number;
  readonly exact_words: string | null;
  readonly deleted_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface FoodQuery {
  readonly meal?: Meal;
  readonly foodKey?: string;
  readonly includeDeleted?: boolean;
}

interface Period {
  readonly from: string;
  readonly to: string;
}

const WATER_COLUMNS = [
  'id',
  'food_day',
  'eaten_at',
  'ml',
  'exact_words',
  'deleted_at',
  'created_at',
  'updated_at',
].join(', ');

const WATER_SELECT = `rowid AS seq, ${WATER_COLUMNS}`;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function compareWaterRows(a: WaterRow, b: WaterRow): number {
  const day = compareText(a.food_day, b.food_day);
  if (day !== 0) return day;
  const time = compareTimes(a.eaten_at, b.eaten_at);
  if (time !== 0) return time;
  const created = compareTimes(a.created_at, b.created_at);
  if (created !== 0) return created;
  return a.seq - b.seq;
}

function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

function formatDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function isValidDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const ms = dayMs(day);
  return Number.isFinite(ms) && formatDay(ms) === day;
}

function addDays(day: string, amount: number): string {
  return formatDay(dayMs(day) + amount * DAY_MS);
}

function laterDay(a: string, b: string): string {
  return a > b ? a : b;
}

function earlierDay(a: string, b: string): string {
  return a < b ? a : b;
}

function startOfWeek(day: string): string {
  const weekday = new Date(dayMs(day)).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

function startOfMonth(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

function endOfMonth(day: string): string {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  return formatDay(Date.UTC(year, month, 0));
}

function nextMonth(day: string): string {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  return formatDay(Date.UTC(year, month, 1));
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
    return this.summaryOf(foodDay, entries, this.liveWaterTotal(foodDay));
  }

  private summaryOf(
    foodDay: string,
    entries: readonly LogEntry[],
    waterMl: number | null,
  ): DaySummary {
    return {
      food_day: foodDay,
      entry_count: entries.length,
      total: sumNutrients(
        entries.map(entry => ({name: entry.name, nutrients: entry.nutrients})),
      ),
      water_ml: waterMl,
      goals: this.goals.forDay(foodDay),
      status: this.days.get(foodDay),
    };
  }

  private logDayOf(
    foodDay: string,
    entries: readonly LogEntry[],
    waterMl: number | null,
  ): LogDay {
    return {
      ...this.summaryOf(foodDay, entries, waterMl),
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
    const waterOnlyDays =
      !filtered && cursor === undefined ? this.waterOnlyDays(from, to) : [];
    const summaryDays = [...new Set([...touchedDays, ...waterOnlyDays])].sort(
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
      ),
    );

    const waterDays = new Set(touchedDays);
    if (cursor !== undefined) waterDays.delete(cursor.food_day);
    if (!filtered && cursor === undefined) {
      for (const day of waterOnlyDays) waterDays.add(day);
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

    const averages: PeriodAverage[] = [];
    const days: LogDay[] = [];
    for (const period of this.periodsFor(from, to, view)) {
      const foodDays = [...foodByDay.keys()]
        .filter(day => day >= period.from && day <= period.to)
        .sort(compareText);
      const waterDays = [...waterByDay.keys()]
        .filter(day => day >= period.from && day <= period.to)
        .sort(compareText);
      if (foodDays.length === 0 && waterDays.length === 0) continue;
      averages.push(
        this.periodAverage(period, foodDays, waterDays, foodByDay, waterByDay),
      );
      if (view === 'day') {
        const day = period.from;
        const entries = foodByDay.get(day) ?? [];
        days.push(
          this.logDayOf(day, entries, this.waterTotal(waterByDay.get(day))),
        );
      }
    }
    return {
      from,
      to,
      entries: [],
      water: [],
      days,
      averages,
      next_cursor: null,
    };
  }

  private periodAverage(
    period: Period,
    foodDays: readonly string[],
    waterDays: readonly string[],
    foodByDay: ReadonlyMap<string, LogEntry[]>,
    waterByDay: ReadonlyMap<string, number[]>,
  ): PeriodAverage {
    const dayTotals = new Map<
      string,
      ReturnType<typeof sumNutrients>['nutrients']
    >();
    for (const day of foodDays) {
      const entries = foodByDay.get(day) ?? [];
      const sum = sumNutrients(
        entries.map(entry => ({name: entry.name, nutrients: entry.nutrients})),
      );
      dayTotals.set(day, sum.nutrients);
    }

    const average = unknownNutrients();
    const daysUsed: PeriodAverage['days_used'] = {};
    const incomplete: PeriodAverage['incomplete'] = [];
    for (const nutrient of NUTRIENT_KEYS) {
      const missingDays: string[] = [];
      let knownSum = 0;
      let knownDays = 0;
      for (const day of foodDays) {
        const entries = foodByDay.get(day) ?? [];
        if (entries.some(entry => entry.nutrients[nutrient] === null)) {
          missingDays.push(day);
        }
        const total = dayTotals.get(day)?.[nutrient];
        if (total !== null && total !== undefined) {
          knownSum += total;
          knownDays++;
        }
      }
      average[nutrient] = knownDays === 0 ? null : round3(knownSum / knownDays);
      daysUsed[nutrient] = knownDays;
      if (missingDays.length > 0) {
        incomplete.push({nutrient, days: missingDays});
      }
    }

    const micros = new Map<string, {sum: number; days: number}>();
    for (const day of foodDays) {
      const values = dayTotals.get(day)?.micros ?? {};
      for (const [key, value] of Object.entries(values)) {
        const current = micros.get(key) ?? {sum: 0, days: 0};
        current.sum += value;
        current.days++;
        micros.set(key, current);
      }
    }
    for (const [key, value] of [...micros.entries()].sort((a, b) =>
      compareText(a[0], b[0]),
    )) {
      average.micros[key] = round3(value.sum / value.days);
      daysUsed[key] = value.days;
    }

    let waterSum = 0;
    for (const day of waterDays) {
      for (const ml of waterByDay.get(day) ?? []) waterSum += ml;
    }
    return {
      from: period.from,
      to: period.to,
      days_with_food: foodDays.length,
      average,
      days_used: daysUsed,
      incomplete,
      water_ml:
        waterDays.length === 0 ? null : round3(waterSum / waterDays.length),
      days_with_water: waterDays.length,
    };
  }

  private periodsFor(
    from: string,
    to: string,
    view: 'day' | 'week' | 'month',
  ): Period[] {
    const periods: Period[] = [];
    if (view === 'day') {
      let cursor = from;
      while (cursor <= to) {
        periods.push({from: cursor, to: cursor});
        cursor = addDays(cursor, 1);
      }
      return periods;
    }
    if (view === 'week') {
      let cursor = startOfWeek(from);
      while (cursor <= to) {
        periods.push({
          from: laterDay(cursor, from),
          to: earlierDay(addDays(cursor, 6), to),
        });
        cursor = addDays(cursor, 7);
      }
      return periods;
    }
    let cursor = startOfMonth(from);
    while (cursor <= to) {
      periods.push({
        from: laterDay(cursor, from),
        to: earlierDay(endOfMonth(cursor), to),
      });
      cursor = nextMonth(cursor);
    }
    return periods;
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
    const dayCount = Math.round((dayMs(to) - dayMs(from)) / DAY_MS) + 1;
    if (dayCount > 366) {
      throw new CrumbError(
        'invalid_input',
        `The range is ${dayCount} days. Send at most 366 days.`,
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

  private waterOnlyDays(from: string, to: string): string[] {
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
    return waterRows
      .map(row => row.food_day)
      .filter(day => !foodDays.has(day))
      .sort(compareText);
  }
}
