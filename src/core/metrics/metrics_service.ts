/** @fileoverview The metrics service. Owner: L9. */
import type Database from 'better-sqlite3';
import type {GetMetricsOutput} from '../../schemas/metrics.ts';
import type {DayStatusService} from '../contracts/days.ts';
import type {DayRules, GoalService} from '../contracts/log.ts';
import type {MetricsService} from '../contracts/metrics.ts';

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

  read(): GetMetricsOutput {
    throw new Error('not ready');
  }
}
