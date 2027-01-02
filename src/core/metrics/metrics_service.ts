/** @fileoverview The metrics service. */
import type Database from 'better-sqlite3';
import {NUTRIENT_KEYS} from '../../schemas/common.ts';
import {GOAL_METRICS} from '../../schemas/log.ts';
import type {Goal, GoalMetric, LogEntry} from '../../schemas/log.ts';
import {LEFT_OUT_REASONS} from '../../schemas/metrics.ts';
import type {
  GetMetricsInput,
  GetMetricsOutput,
  GroupBy,
  MetricGroup,
  MetricName,
  NutrientMetrics,
} from '../../schemas/metrics.ts';
import type {DayStatusService} from '../contracts/days.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {DayRules, GoalService} from '../contracts/log.ts';
import type {MetricsService} from '../contracts/metrics.ts';
import {addDays, dayCount, eachDay, FIRST_DAY} from '../day/calendar.ts';
import type {EntryTable} from '../log/entry_writes.ts';
import {LOG_SELECT, toLogEntry} from '../log/log_rows.ts';
import type {LogRow} from '../log/log_rows.ts';
import {nutrientDays} from './coverage.ts';
import {selectDays} from './day_selection.ts';
import {energyPercent, perThousandKcal} from './energy.ts';
import {judgeGoals} from './goal_results.ts';
import {groupDays} from './groups.ts';
import {comparePeriods, describeValues} from './statistics.ts';
import {topFoods} from './top_foods.ts';
import type {DayData, DaySelection, DayValue, Period} from './types.ts';
import {entryValue} from './values.ts';

const DEFAULT_DAYS = 7;
const MAX_DAYS = 366;
const MAX_GROUPS = 62;

/** These names exist also before an entry has a value for them. */
const STANDARD_NAMES: ReadonlySet<MetricName> = new Set([
  ...NUTRIENT_KEYS,
  ...GOAL_METRICS,
]);

/** The nutrients that have a percent of energy. */
const ENERGY_NAMES: ReadonlySet<MetricName> = new Set([
  'protein_g',
  'carbs_g',
  'fat_g',
  'saturated_fat_g',
]);

/** Gives the values of one nutrient for a set of days. */
type ValuesOf = (
  selection: Pick<DaySelection, 'food_days' | 'water_days'>,
  nutrient: MetricName,
) => DayValue[];

function refuse(message: string): never {
  throw new CrumbError('invalid_input', message);
}

function isGoalMetric(name: MetricName): name is GoalMetric {
  return (GOAL_METRICS as readonly string[]).includes(name);
}

/** True if `count` days before `day` there is still a food day. */
function hasDaysBefore(day: string, count: number): boolean {
  return dayCount(FIRST_DAY, day) > count;
}

/** The period of the input, with the defaults. */
function periodOf(input: GetMetricsInput, today: string): Period {
  const to = input.to ?? addDays(today, -1);
  if (input.from === undefined && !hasDaysBefore(to, DEFAULT_DAYS - 1)) {
    refuse(
      `The default period of ${DEFAULT_DAYS} days starts before ` +
        `${FIRST_DAY}. Send from on or after ${FIRST_DAY}.`,
    );
  }
  const from = input.from ?? addDays(to, 1 - DEFAULT_DAYS);
  if (from > to) {
    refuse(
      `from (${from}) is after to (${to}). ` +
        `Send a from on or before ${to}, or send a later to.`,
    );
  }
  const length = dayCount(from, to);
  if (length > MAX_DAYS) {
    refuse(
      `The period has ${length} days. Send from and to with ` +
        `at most ${MAX_DAYS} days.`,
    );
  }
  return {from, to};
}

/** Refuses the inputs that do not work together. */
function checkInput(input: GetMetricsInput): void {
  const {group_by: groupBy, compare} = input;
  if (compare !== undefined && groupBy !== undefined) {
    refuse('compare does not work with group_by. Send only one of them.');
  }
  if (groupBy !== 'food') return;
  const names = new Set(input.nutrients);
  if (names.size !== 1 || names.has('water_ml')) {
    refuse(
      'group_by food takes exactly one nutrient, and not water_ml. ' +
        'Send, for example, nutrients ["protein_g"].',
    );
  }
}

/**
 * True if the goal of the metric is active on a day of the period. `judgeGoals`
 * has the rule for the goal of a day, so this asks it about each day.
 */
function hasActiveGoal(
  metric: GoalMetric,
  period: Period,
  goals: readonly Goal[],
): boolean {
  const probes = eachDay(period.from, period.to).map(foodDay => ({
    food_day: foodDay,
    known: 0,
    entries: 0,
    missing: 0,
    has_value: true,
    counts: true,
  }));
  return judgeGoals(metric, probes, goals).length > 0;
}

/** The list of the client, or the default list. No name is there two times. */
function namesOf(
  input: GetMetricsInput,
  period: Period,
  goals: readonly Goal[],
): MetricName[] {
  const names = input.nutrients ?? [
    ...NUTRIENT_KEYS,
    'water_ml',
    ...GOAL_METRICS.filter(metric => hasActiveGoal(metric, period, goals)),
  ];
  return [...new Set(names)];
}

function figuresOf(
  name: MetricName,
  selection: DaySelection,
  valuesOf: ValuesOf,
  goals: readonly Goal[],
): NutrientMetrics {
  const values = valuesOf(selection, name);
  return {
    nutrient: name,
    ...describeValues(values),
    ...(ENERGY_NAMES.has(name)
      ? {
          energy_percent: energyPercent(
            name,
            values,
            valuesOf(selection, 'kcal'),
          ),
        }
      : {}),
    ...(name === 'fibre_g'
      ? {
          per_1000_kcal: perThousandKcal(values, valuesOf(selection, 'kcal')),
        }
      : {}),
    goals: isGoalMetric(name) ? judgeGoals(name, values, goals) : [],
  };
}

function groupsOf(
  groupBy: Exclude<GroupBy, 'food'>,
  selection: DaySelection,
  names: readonly MetricName[],
  valuesOf: ValuesOf,
): MetricGroup[] {
  const groups = groupDays(groupBy, selection);
  if (groups.length > MAX_GROUPS) {
    refuse(
      `There are ${groups.length} groups, and the maximum is ${MAX_GROUPS}. ` +
        'Send group_by week or month, or a shorter period.',
    );
  }
  return groups.map(group => ({
    key: group.key,
    days: group.food_days.length,
    values: Object.fromEntries(
      names.map(name => {
        const {mean, days_used} = describeValues(valuesOf(group, name));
        return [name, {mean, days_used}];
      }),
    ),
  }));
}

function leftOutOf(
  selection: DaySelection,
): GetMetricsOutput['days']['left_out'] {
  return LEFT_OUT_REASONS.map(reason => ({
    reason,
    food_days: selection.left_out
      .filter(day => day.reason === reason)
      .map(day => day.food_day),
  })).filter(part => part.food_days.length > 0);
}

/** `MetricsService` on `main.db`. */
export class SqliteMetricsService implements MetricsService {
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

  read(input: GetMetricsInput): GetMetricsOutput {
    checkInput(input);
    // One transaction, so that all reads see the same database state.
    return this.db.transaction(() => this.collect(input))();
  }

  private collect(input: GetMetricsInput): GetMetricsOutput {
    const today = this.rules.today();
    const period = periodOf(input, today);
    const length = dayCount(period.from, period.to);
    if (input.compare !== undefined && !hasDaysBefore(period.from, length)) {
      refuse(
        `The period before starts before ${FIRST_DAY}. ` +
          'Send a later from, or leave out compare.',
      );
    }
    const before =
      input.compare === undefined
        ? null
        : {
            from: addDays(period.from, -length),
            to: addDays(period.from, -1),
          };
    // The period before ends where the period starts, so one range has both.
    const data = this.load(before?.from ?? period.from, period.to);
    const selection = selectDays(period, today, data);
    const previous = before === null ? null : selectDays(before, today, data);
    const goals = this.goals.list();
    const names = namesOf(input, period, goals);
    const absent = this.absentNames(names, [selection, previous]);
    // A fast day has a true 0, but not for a name that no entry has.
    const valuesOf: ValuesOf = (days, name) =>
      absent.has(name) ? [] : nutrientDays(days, name);

    const groupBy = input.group_by;
    const nutrients =
      groupBy !== undefined
        ? []
        : names.map(name => {
            const figures = figuresOf(name, selection, valuesOf, goals);
            if (previous === null) return figures;
            const old = describeValues(valuesOf(previous, name));
            return {...figures, previous: comparePeriods(figures, old)};
          });
    let foods: GetMetricsOutput['foods'] = null;
    const [first] = names;
    if (groupBy === 'food' && first !== undefined) {
      foods = topFoods(first, selection.food_days, input.limit);
      if (absent.has(first)) foods = {...foods, known_total: null};
    }
    return {
      ...period,
      log_start: {
        food: this.firstDay('log_entries'),
        water: this.firstDay('water_entries'),
      },
      days: {
        in_period: length,
        counted: selection.food_days.length,
        water_counted: selection.water_days.length,
        left_out: leftOutOf(selection),
        check_days: [...selection.check_days],
      },
      previous: before,
      nutrients,
      groups:
        groupBy === undefined || groupBy === 'food'
          ? []
          : groupsOf(groupBy, selection, names, valuesOf),
      foods,
    };
  }

  /** The first day with an entry that is not deleted. It uses the day index. */
  private firstDay(table: EntryTable): string | null {
    const day = this.db
      .prepare(
        `SELECT food_day FROM ${table} WHERE deleted_at IS NULL
         ORDER BY food_day LIMIT 1`,
      )
      .pluck()
      .get() as string | undefined;
    return day ?? null;
  }

  /** The data of each day that has food, water or a status. */
  private load(from: string, to: string): DayData[] {
    const entries = new Map<string, LogEntry[]>();
    const rows = this.db
      .prepare(
        `SELECT ${LOG_SELECT} FROM log_entries
         WHERE food_day >= ? AND food_day <= ? AND deleted_at IS NULL`,
      )
      .all(from, to) as LogRow[];
    for (const row of rows) {
      const list = entries.get(row.food_day) ?? [];
      list.push(toLogEntry(row));
      entries.set(row.food_day, list);
    }
    const waterRows = this.db
      .prepare(
        `SELECT food_day, SUM(ml) AS ml FROM water_entries
         WHERE food_day >= ? AND food_day <= ? AND deleted_at IS NULL
         GROUP BY food_day`,
      )
      .all(from, to) as {food_day: string; ml: number}[];
    const water = new Map(waterRows.map(row => [row.food_day, row.ml]));
    const statuses = this.days.range(from, to);
    const foodDays = new Set([
      ...entries.keys(),
      ...water.keys(),
      ...statuses.keys(),
    ]);
    return [...foodDays].sort().map(foodDay => ({
      food_day: foodDay,
      status: statuses.get(foodDay) ?? null,
      entries: entries.get(foodDay) ?? [],
      water_ml: water.get(foodDay) ?? null,
    }));
  }

  /**
   * The names that no entry of the log has, for example a typing error. Only a
   * fast day can give such a name a value, so without one the set is empty.
   */
  private absentNames(
    names: readonly MetricName[],
    selections: readonly (DaySelection | null)[],
  ): ReadonlySet<MetricName> {
    const days = selections.flatMap(selection => selection?.food_days ?? []);
    if (!days.some(day => day.status === 'fast')) return new Set();
    const unseen = names.filter(
      name =>
        !STANDARD_NAMES.has(name) &&
        name !== 'water_ml' &&
        !days.some(day =>
          day.entries.some(entry => entryValue(entry, name) !== null),
        ),
    );
    if (unseen.length === 0) return new Set();
    const rows = this.db
      .prepare(
        `SELECT DISTINCT micro.key AS name
         FROM log_entries AS e, json_each(e.micros_json) AS micro
         WHERE e.deleted_at IS NULL AND micro.type IN ('integer', 'real')
           AND micro.key IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(unseen)) as {name: string}[];
    const found = new Set(rows.map(row => row.name));
    return new Set(unseen.filter(name => !found.has(name)));
  }
}
