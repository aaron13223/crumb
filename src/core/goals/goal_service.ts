/** @fileoverview Goals with start dates, backed by SQLite. */
import type Database from 'better-sqlite3';
import {GOAL_METRICS} from '../../schemas/log.ts';
import type {Goal} from '../../schemas/log.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {GoalService} from '../contracts/log.ts';

interface GoalRow {
  readonly metric: Goal['metric'];
  readonly kind: Goal['kind'];
  readonly amount: number | null;
  readonly amount_max: number | null;
  readonly start_date: string;
}

function toGoal(row: GoalRow): Goal {
  return {
    metric: row.metric,
    kind: row.kind,
    amount: row.amount,
    ...(row.amount_max === null ? {} : {amount_max: row.amount_max}),
    start_date: row.start_date,
  };
}

/**
 * Throws if `amount_max` does not agree with the kind and the amount. A goal
 * with `amount` null ends the metric, so its kind has no effect.
 */
function checkRange(goal: Goal): void {
  const {metric, kind, amount, amount_max: max, start_date: from} = goal;
  const name = `The ${metric} goal from ${from}`;
  let problem: string | null = null;
  if (max === undefined) {
    if (kind === 'range' && amount !== null) {
      problem = `${name} is a range. Send amount_max as the maximum.`;
    }
  } else if (amount === null) {
    problem = `${name} has amount null. To end the goal, remove amount_max. For a range, send amount as the minimum.`;
  } else if (kind !== 'range') {
    problem = `${name} has amount_max, but its kind is ${kind}. Remove amount_max, or send the kind range.`;
  } else if (max <= amount) {
    problem = `${name} has an incorrect range. Send an amount_max that is larger than amount.`;
  }
  if (problem !== null) throw new CrumbError('invalid_input', problem);
}

function metricOrder(metric: Goal['metric']): number {
  return GOAL_METRICS.indexOf(metric);
}

/** Goals in `main.db`. A day uses the newest goal that started on or before it. */
export class SqliteGoalService implements GoalService {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  /** Stores all goals or none. Throws `invalid_input` for a bad range. */
  set(goals: readonly Goal[]): void {
    for (const goal of goals) checkRange(goal);
    const upsert = this.db.prepare(
      `INSERT INTO goals (metric, kind, amount, amount_max, start_date)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(metric, start_date) DO UPDATE SET
         kind = excluded.kind,
         amount = excluded.amount,
         amount_max = excluded.amount_max`,
    );
    const write = this.db.transaction(() => {
      for (const goal of goals) {
        upsert.run(
          goal.metric,
          goal.kind,
          goal.amount,
          goal.amount_max ?? null,
          goal.start_date,
        );
      }
    });
    write();
  }

  forDay(foodDay: string): Goal[] {
    const rows = this.db
      .prepare(
        `SELECT metric, kind, amount, amount_max, start_date FROM goals
         WHERE start_date <= ?
         ORDER BY start_date DESC`,
      )
      .all(foodDay) as GoalRow[];
    const newest = new Map<Goal['metric'], GoalRow>();
    for (const row of rows) {
      if (!newest.has(row.metric)) newest.set(row.metric, row);
    }
    return [...newest.values()]
      .filter(row => row.amount !== null)
      .sort((a, b) => metricOrder(a.metric) - metricOrder(b.metric))
      .map(toGoal);
  }

  list(): Goal[] {
    const rows = this.db
      .prepare('SELECT metric, kind, amount, amount_max, start_date FROM goals')
      .all() as GoalRow[];
    return rows
      .sort(
        (a, b) =>
          metricOrder(a.metric) - metricOrder(b.metric) ||
          a.start_date.localeCompare(b.start_date),
      )
      .map(toGoal);
  }
}
