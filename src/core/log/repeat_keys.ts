/** @fileoverview Repeats of a write call, remembered for 24 hours. */
import {createHash} from 'node:crypto';
import type Database from 'better-sqlite3';
import {CrumbError} from '../contracts/errors.ts';
import type {RepeatKeys} from '../contracts/log.ts';
import type {Clock} from '../contracts/platform.ts';

const REPEAT_TTL_MS = 24 * 60 * 60 * 1000;

interface RepeatRow {
  readonly key: string;
  readonly request_hash: string;
  readonly answer_json: string;
  readonly created_at: string;
}

interface ExpiringRow {
  readonly key: string;
  readonly created_at: string;
}

function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value
      .map(item => (item === undefined ? 'null' : canonicalJson(item)))
      .join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter(key => record[key] !== undefined)
      .sort();
    const pairs = keys.map(
      key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`,
    );
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function hashRequest(request: unknown): string {
  return createHash('sha256').update(canonicalJson(request)).digest('hex');
}

/** Repeat keys kept in `main.db`. */
export class SqliteRepeatKeys implements RepeatKeys {
  private readonly db: Database.Database;
  private readonly clock: Clock;

  constructor(db: Database.Database, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  run<T>(
    key: string | undefined,
    request: unknown,
    action: () => T,
    isFinal: (answer: T) => boolean = () => true,
  ): T {
    if (key === undefined) {
      return this.db.transaction(() => action())();
    }
    const requestHash = hashRequest(request);
    const now = this.clock.now();
    this.deleteExpired(now);
    return this.db.transaction(() => {
      const existing = this.db
        .prepare(
          'SELECT key, request_hash, answer_json, created_at FROM repeat_keys WHERE key = ?',
        )
        .get(key) as RepeatRow | undefined;
      if (existing !== undefined) {
        if (existing.request_hash !== requestHash) {
          throw new CrumbError(
            'repeat_conflict',
            `Repeat key "${key}" was already used with different content. ` +
              'Send the same content or a new repeat_key.',
          );
        }
        return JSON.parse(existing.answer_json) as T;
      }
      const answer = action();
      if (!isFinal(answer)) return answer;
      const serialized = JSON.stringify(answer) ?? 'null';
      this.db
        .prepare(
          'INSERT INTO repeat_keys (key, request_hash, answer_json, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(key, requestHash, serialized, now.toISOString());
      return answer;
    })();
  }

  private deleteExpired(now: Date): void {
    const rows = this.db
      .prepare('SELECT key, created_at FROM repeat_keys')
      .all() as ExpiringRow[];
    const remove = this.db.prepare('DELETE FROM repeat_keys WHERE key = ?');
    for (const row of rows) {
      const age = now.getTime() - Date.parse(row.created_at);
      if (!(age < REPEAT_TTL_MS)) remove.run(row.key);
    }
  }
}
