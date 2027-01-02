/** @fileoverview The call that made an entry, and its two columns. */
import type {MadeBy} from '../contracts/log.ts';

/** The two `made_by` columns of a food or water row. */
export interface MadeByRow {
  readonly made_by_key: string | null;
  readonly made_by_item: number | null;
}

/** `made_by` of an entry of one call. A call without a repeat key has none. */
export function madeBy(
  repeatKey: string | undefined,
  item: number | null,
): MadeBy | null {
  return repeatKey === undefined ? null : {repeat_key: repeatKey, item};
}

/** The public form of the two columns. */
export function madeByOfRow(row: MadeByRow): MadeBy | null {
  return madeBy(row.made_by_key ?? undefined, row.made_by_item);
}

/** The values of `made_by_key` and `made_by_item`, in this order. */
export function madeByValues(
  value: MadeBy | null | undefined,
): [string | null, number | null] {
  return [value?.repeat_key ?? null, value?.item ?? null];
}
