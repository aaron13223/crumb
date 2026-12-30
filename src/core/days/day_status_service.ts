/** @fileoverview The status of food days, backed by SQLite. Owner: L1. */
import type Database from 'better-sqlite3';
import type {DayStatus} from '../../schemas/log.ts';
import type {DayStatusService} from '../contracts/days.ts';
import type {DayRules} from '../contracts/log.ts';
import type {Clock} from '../contracts/platform.ts';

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

  get(): DayStatus | null {
    // Not ready. The day summaries call this, so it must not throw. No status
    // can be stored before `set` works.
    return null;
  }

  range(): ReadonlyMap<string, DayStatus> {
    // Not ready. See `get`.
    return new Map();
  }

  set(): void {
    throw new Error('not ready');
  }
}
