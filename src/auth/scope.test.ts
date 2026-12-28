import {describe, expect, it} from 'vitest';
import type {TokenInfo, TokenScope} from '../core/contracts/access.ts';
import {requireWrite} from './scope.ts';

function token(scope: TokenScope): TokenInfo {
  return {
    id: 'token:test000001',
    name: 'test client',
    scope,
    created_at: '2026-12-27T07:35:00.000Z',
    last_used_at: null,
    revoked_at: null,
  };
}

describe('requireWrite', () => {
  it('allows only a write token', () => {
    expect(requireWrite(token('write'))).toBe(true);
    expect(requireWrite(token('read'))).toBe(false);
  });
});
