/** @fileoverview Client tokens in `main.db`, with only the SHA-256 hash stored. */
import {createHash, randomBytes} from 'node:crypto';
import type Database from 'better-sqlite3';
import type {
  TokenInfo,
  TokenScope,
  TokenService,
} from '../core/contracts/access.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import type {Clock} from '../core/contracts/platform.ts';
import {newId} from '../core/db/ids.ts';

const TOKEN_PREFIX = 'crumb_';
const TOKEN_SHAPE = /^crumb_[A-Za-z0-9_-]{43}$/;
const LAST_USED_STEP_MS = 60_000;

interface TokenRow {
  readonly id: string;
  readonly name: string;
  readonly scope: TokenScope;
  readonly created_at: string;
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function toTokenInfo(row: TokenRow): TokenInfo {
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    revoked_at: row.revoked_at,
  };
}

function isScope(value: string): value is TokenScope {
  return value === 'read' || value === 'write';
}

function shouldUpdateLastUsed(lastUsedAt: string | null, now: Date): boolean {
  if (lastUsedAt === null) return true;
  const previous = Date.parse(lastUsedAt);
  return (
    !Number.isFinite(previous) || now.getTime() - previous >= LAST_USED_STEP_MS
  );
}

/** Tokens stored in the `tokens` table of `main.db`. */
export class SqliteTokenService implements TokenService {
  private readonly db: Database.Database;
  private readonly clock: Clock;

  constructor(db: Database.Database, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  issue(name: string, scope: TokenScope): {token: string; info: TokenInfo} {
    const trimmed = name.trim();
    if (trimmed === '') {
      throw new CrumbError('invalid_input', 'Token name must not be empty.');
    }
    if (!isScope(scope)) {
      throw new CrumbError(
        'invalid_input',
        'Token scope must be read or write.',
      );
    }
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const now = this.clock.now().toISOString();
    const info: TokenInfo = {
      id: newId('token'),
      name: trimmed,
      scope,
      created_at: now,
      last_used_at: null,
      revoked_at: null,
    };
    this.db
      .prepare(
        `INSERT INTO tokens (id, name, scope, hash, created_at, last_used_at, revoked_at)
         VALUES (@id, @name, @scope, @hash, @created_at, NULL, NULL)`,
      )
      .run({
        id: info.id,
        name: info.name,
        scope: info.scope,
        hash: hashToken(token),
        created_at: info.created_at,
      });
    return {token, info};
  }

  list(): TokenInfo[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, scope, created_at, last_used_at, revoked_at
         FROM tokens ORDER BY created_at, rowid`,
      )
      .all() as TokenRow[];
    return rows.map(toTokenInfo);
  }

  revoke(id: string): boolean {
    const row = this.db
      .prepare('SELECT revoked_at FROM tokens WHERE id = ?')
      .get(id) as {revoked_at: string | null} | undefined;
    if (row === undefined) return false;
    if (row.revoked_at !== null) return true;
    const now = this.clock.now().toISOString();
    this.db
      .prepare('UPDATE tokens SET revoked_at = ? WHERE id = ?')
      .run(now, id);
    return true;
  }

  verify(token: string): TokenInfo | null {
    if (!TOKEN_SHAPE.test(token)) return null;
    const row = this.db
      .prepare(
        `SELECT id, name, scope, created_at, last_used_at, revoked_at
         FROM tokens WHERE hash = ?`,
      )
      .get(hashToken(token)) as TokenRow | undefined;
    if (row === undefined || row.revoked_at !== null) return null;

    const now = this.clock.now();
    if (!shouldUpdateLastUsed(row.last_used_at, now)) return toTokenInfo(row);
    const lastUsedAt = now.toISOString();
    this.db
      .prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?')
      .run(lastUsedAt, row.id);
    return toTokenInfo({...row, last_used_at: lastUsedAt});
  }
}
