import {createHash} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {FixedClock, memoryMain} from '../../tests/fixtures/core.ts';
import type {TokenScope} from '../core/contracts/access.ts';
import {CrumbError} from '../core/contracts/errors.ts';
import {SqliteTokenService} from './token_service.ts';

interface StoredToken {
  readonly id: string;
  readonly name: string;
  readonly scope: string;
  readonly hash: string;
  readonly created_at: string;
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
}

function hashOf(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function storedRow(db: ReturnType<typeof memoryMain>, id: string): StoredToken {
  const row = db
    .prepare(
      `SELECT id, name, scope, hash, created_at, last_used_at, revoked_at
       FROM tokens WHERE id = ?`,
    )
    .get(id) as StoredToken | undefined;
  if (row === undefined) throw new Error(`missing token row ${id}`);
  return row;
}

describe('SqliteTokenService.issue', () => {
  it('returns a crumb_ token with 32 random bytes and stores only its SHA-256 hash', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const service = new SqliteTokenService(db, clock);

    const {token, info} = service.issue('laptop', 'write');

    expect(token).toMatch(/^crumb_[A-Za-z0-9_-]{43}$/);
    expect(token.length).toBe(49);
    expect(info).toEqual({
      id: info.id,
      name: 'laptop',
      scope: 'write',
      created_at: clock.now().toISOString(),
      last_used_at: null,
      revoked_at: null,
    });
    expect(info.id).toMatch(/^token:[a-z0-9]{10}$/);

    const row = storedRow(db, info.id);
    expect(row.hash).toBe(hashOf(token));
    expect(row.hash).not.toBe(token);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row).toEqual({
      ...info,
      hash: hashOf(token),
    });
    db.close();
  });

  it('makes a different token each time', () => {
    const db = memoryMain();
    const service = new SqliteTokenService(db, new FixedClock());
    expect(service.issue('a', 'read').token).not.toBe(
      service.issue('a', 'read').token,
    );
    db.close();
  });

  it('rejects a blank name and an unknown scope', () => {
    const db = memoryMain();
    const service = new SqliteTokenService(db, new FixedClock());
    expect(() => service.issue('   ', 'read')).toThrow(CrumbError);
    const badScope = 'admin' as unknown as TokenScope;
    expect(() => service.issue('client', badScope)).toThrow(/scope/);
    expect(service.list()).toEqual([]);
    db.close();
  });
});

describe('SqliteTokenService.list', () => {
  it('lists tokens in insertion order and never leaks hashes', () => {
    const db = memoryMain();
    const service = new SqliteTokenService(db, new FixedClock());
    const first = service.issue('first', 'read');
    const second = service.issue('second', 'write');

    const listed = service.list();

    expect(listed).toEqual([first.info, second.info]);
    for (const item of listed) {
      expect(Object.keys(item).sort()).toEqual([
        'created_at',
        'id',
        'last_used_at',
        'name',
        'revoked_at',
        'scope',
      ]);
    }
    db.close();
  });
});

describe('SqliteTokenService.verify', () => {
  it('rejects a wrong shape before touching the database', () => {
    const db = memoryMain();
    const service = new SqliteTokenService(db, new FixedClock());
    db.close();

    for (const bad of [
      '',
      'crumb_',
      `crumb_${'a'.repeat(42)}`,
      `crumb_${'a'.repeat(44)}`,
      `crumb_${'a'.repeat(42)}+`,
      `other_${'a'.repeat(43)}`,
      `crumb_${'a'.repeat(43)} `,
    ]) {
      expect(service.verify(bad)).toBeNull();
    }
  });

  it('returns null for a correctly shaped unknown token', () => {
    const db = memoryMain();
    const service = new SqliteTokenService(db, new FixedClock());
    expect(service.verify(`crumb_${'A'.repeat(43)}`)).toBeNull();
    db.close();
  });

  it('records last_used_at and returns the updated token', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const service = new SqliteTokenService(db, clock);
    const {token, info} = service.issue('laptop', 'read');

    const verified = service.verify(token);

    expect(verified).toEqual({
      ...info,
      last_used_at: clock.now().toISOString(),
    });
    expect(storedRow(db, info.id).last_used_at).toBe(clock.now().toISOString());
    db.close();
  });

  it('updates last_used_at at most once a minute', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const service = new SqliteTokenService(db, clock);
    const {token, info} = service.issue('laptop', 'read');

    const first = service.verify(token);
    if (first === null) throw new Error('valid token was rejected');
    const firstUsed = first.last_used_at;
    if (firstUsed === null) throw new Error('last_used_at was not set');

    clock.set(new Date(Date.parse(firstUsed) + 59_000).toISOString());
    const second = service.verify(token);
    expect(second?.last_used_at).toBe(firstUsed);
    expect(storedRow(db, info.id).last_used_at).toBe(firstUsed);

    clock.set(new Date(Date.parse(firstUsed) + 60_000).toISOString());
    const third = service.verify(token);
    expect(third?.last_used_at).toBe(clock.now().toISOString());
    expect(third?.last_used_at).not.toBe(firstUsed);
    expect(storedRow(db, info.id).last_used_at).toBe(clock.now().toISOString());
    db.close();
  });
});

describe('SqliteTokenService.revoke', () => {
  it('revokes a token, keeps it in the list with a timestamp, and verify returns null', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const service = new SqliteTokenService(db, clock);
    const {token, info} = service.issue('old phone', 'write');

    expect(service.revoke(info.id)).toBe(true);

    const listed = service.list();
    expect(listed).toEqual([{...info, revoked_at: clock.now().toISOString()}]);
    expect(service.verify(token)).toBeNull();
    expect(storedRow(db, info.id).last_used_at).toBeNull();
    db.close();
  });

  it('returns false for an unknown id and is idempotent for a known one', () => {
    const db = memoryMain();
    const clock = new FixedClock();
    const service = new SqliteTokenService(db, clock);
    const {info} = service.issue('old phone', 'read');

    expect(service.revoke('token:missing000')).toBe(false);
    expect(service.revoke(info.id)).toBe(true);
    const revokedAt = storedRow(db, info.id).revoked_at;
    clock.set(
      new Date(Date.parse(clock.now().toISOString()) + 60_000).toISOString(),
    );
    expect(service.revoke(info.id)).toBe(true);
    expect(storedRow(db, info.id).revoked_at).toBe(revokedAt);
    db.close();
  });
});
