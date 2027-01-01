/** @fileoverview Repeats of a write call. The keys do not expire. */
import {createHash} from 'node:crypto';
import type Database from 'better-sqlite3';
import {CrumbError} from '../contracts/errors.ts';
import type {RepeatCall, RepeatKeys} from '../contracts/log.ts';
import type {Clock} from '../contracts/platform.ts';

interface RepeatRow {
  readonly call: string;
  readonly request_hash: string;
  readonly answer_json: string;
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
    call: RepeatCall,
    key: string | undefined,
    request: unknown,
    action: () => T,
    isFinal: (answer: T) => boolean = () => true,
  ): T {
    if (key === undefined) {
      return this.db.transaction(() => action())();
    }
    const requestHash = hashRequest(request);
    return this.db.transaction(() => {
      const existing = this.db
        .prepare(
          'SELECT call, request_hash, answer_json FROM repeat_keys WHERE key = ?',
        )
        .get(key) as RepeatRow | undefined;
      if (existing !== undefined) {
        if (existing.call !== call) {
          throw new CrumbError(
            'repeat_conflict',
            `Repeat key "${key}" was already used for the call ${existing.call}. ` +
              'Send a new repeat_key for each new action.',
          );
        }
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
          'INSERT INTO repeat_keys (key, call, request_hash, answer_json, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          key,
          call,
          requestHash,
          serialized,
          this.clock.now().toISOString(),
        );
      return answer;
    })();
  }
}
