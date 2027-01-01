/** @fileoverview The status of food days, backed by SQLite. */
import type Database from 'better-sqlite3';
import type {DayStatus} from '../../schemas/log.ts';
import type {DayStatusService} from '../contracts/days.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {DayRules} from '../contracts/log.ts';
import type {Clock} from '../contracts/platform.ts';
import {checkVersion} from '../db/versions.ts';

/** A day has food if it has an entry that is not deleted. */
const HAS_FOOD_SQL = `EXISTS (
  SELECT 1 FROM log_entries AS e
  WHERE e.food_day = s.food_day AND e.deleted_at IS NULL
)`;

/** The stored statuses that apply. Water is not food. */
const APPLIED_SQL = `
  SELECT s.food_day, s.status FROM day_status AS s
  WHERE s.food_day >= ? AND s.food_day <= ?
    AND s.status IS NOT NULL
    AND CASE s.status
      WHEN 'fast' THEN NOT ${HAS_FOOD_SQL}
      WHEN 'complete' THEN ${HAS_FOOD_SQL}
      ELSE 1
    END
  ORDER BY s.food_day
`;

interface StatusRow {
  readonly food_day: string;
  readonly status: DayStatus;
}

/** `DayStatusService` in `main.db`, table `day_status`. */
export class SqliteDayStatusService implements DayStatusService {
  private readonly db: Database.Database;
  private readonly clock: Clock;
  private readonly rules: DayRules;

  constructor(options: {db: Database.Database; clock: Clock; rules: DayRules}) {
    this.db = options.db;
    this.clock = options.clock;
    this.rules = options.rules;
  }

  get(foodDay: string): DayStatus | null {
    return this.range(foodDay, foodDay).get(foodDay) ?? null;
  }

  range(from: string, to: string): ReadonlyMap<string, DayStatus> {
    const rows = this.db.prepare(APPLIED_SQL).all(from, to) as StatusRow[];
    return new Map(rows.map(row => [row.food_day, row.status]));
  }

  versions(from: string, to: string): ReadonlyMap<string, number> {
    const rows = this.db
      .prepare(
        'SELECT food_day, version FROM day_status WHERE food_day >= ? AND food_day <= ?',
      )
      .all(from, to) as {food_day: string; version: number}[];
    return new Map(rows.map(row => [row.food_day, row.version]));
  }

  set(foodDay: string, status: DayStatus | null, version?: number): number {
    return this.db.transaction(() => {
      const present = this.versions(foodDay, foodDay).get(foodDay) ?? 0;
      checkVersion(`The status of ${foodDay}`, present, version);
      if (status !== null) this.check(foodDay, status);
      this.db
        .prepare(
          `INSERT INTO day_status (food_day, status, version, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(food_day) DO UPDATE SET
             status = excluded.status,
             version = excluded.version,
             updated_at = excluded.updated_at`,
        )
        .run(foodDay, status, present + 1, this.clock.now().toISOString());
      return present + 1;
    })();
  }

  private check(foodDay: string, status: DayStatus): void {
    const today = this.rules.today();
    if (foodDay > today) {
      throw new CrumbError(
        'invalid_input',
        `${foodDay} is after today (${today}). ` +
          `Send a food_day on or before ${today}, or send status null.`,
      );
    }
    if (status === 'incomplete') return;
    const hasFood =
      this.db
        .prepare(
          'SELECT 1 FROM log_entries WHERE food_day = ? AND deleted_at IS NULL',
        )
        .get(foodDay) !== undefined;
    if (status === 'fast' && hasFood) {
      throw new CrumbError(
        'invalid_input',
        `${foodDay} has food in the log, so fast is not possible. ` +
          'Send status complete or incomplete. ' +
          'If the user did not eat, remove the entries with delete_item first.',
      );
    }
    if (status === 'complete' && !hasFood) {
      throw new CrumbError(
        'invalid_input',
        `${foodDay} has no food in the log, so complete is not possible. ` +
          'Log the food first. If the user did not eat, send status fast. ' +
          'If food is not in the log, send status incomplete.',
      );
    }
  }
}
