/** @fileoverview Checks of a token's scope for the API and MCP layers. */
import type {TokenInfo} from '../core/contracts/access.ts';

/** True when the token can write. A write token also reads. */
export function requireWrite(token: TokenInfo): boolean {
  return token.scope === 'write';
}
