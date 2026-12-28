/** @fileoverview Goals with start dates, backed by SQLite. */
import type Database from 'better-sqlite3';
import {GOAL_METRICS} from '../../schemas/log.ts';
import type {Goal} from '../../schemas/log.ts';
import type {GoalService} from '../contracts/log.ts';

interface GoalRow {
  readonly metric: Goal['metric'];
  readonly kind: Goal['kind'];
  readonly amount: number | null;
  readonly start_date: string;
}

function toGoal(row: GoalRow): Goal {
  return {
    metric: row.metric,
    kind: row.kind,
    amount: row.amount,
    start_date: row.start_date,
  };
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

  set(goals: readonly Goal[]): void {
    const upsert = this.db.prepare(
      `INSERT INTO goals (metric, kind, amount, start_date)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(metric, start_date) DO UPDATE SET
         kind = excluded.kind,
         amount = excluded.amount`,
    );
    const write = this.db.transaction(() => {
      for (const goal of goals) {
        upsert.run(goal.metric, goal.kind, goal.amount, goal.start_date);
      }
    });
    write();
  }

  forDay(foodDay: string): Goal[] {
    const rows = this.db
      .prepare(
        `SELECT metric, kind, amount, start_date FROM goals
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
      .prepare('SELECT metric, kind, amount, start_date FROM goals')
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
