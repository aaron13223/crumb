import {join} from 'node:path';

/** Joins two path segments. */
export function coreJoin(left: string, right: string): string {
  return join(left, right);
}
