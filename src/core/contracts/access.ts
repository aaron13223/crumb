/** @fileoverview Client tokens. */

/** What a token can do. `write` includes `read`. */
export type TokenScope = 'read' | 'write';

/** A token as it is listed. Never has the token or its hash. */
export interface TokenInfo {
  readonly id: string;
  readonly name: string;
  readonly scope: TokenScope;
  readonly created_at: string;
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
}

/** Tokens of clients, in `main.db`. Only the SHA-256 hash is stored. */
export interface TokenService {
  /** The token itself is returned here once, and never again. */
  issue(name: string, scope: TokenScope): {token: string; info: TokenInfo};
  list(): TokenInfo[];
  revoke(id: string): boolean;
  /** Returns null for an unknown or revoked token. */
  verify(token: string): TokenInfo | null;
}
