/** @fileoverview Names the item of a list in the message of an error. */
import {CrumbError} from '../contracts/errors.ts';

/** Runs `action`. A `CrumbError` from it names `list[index]`. */
export function withItemPosition<T>(
  index: number,
  action: () => T,
  list: 'items' | 'entries' = 'items',
): T {
  try {
    return action();
  } catch (error) {
    if (!(error instanceof CrumbError)) throw error;
    throw new CrumbError(
      error.code,
      `${list}[${index}]: ${error.message}`,
      error.details,
    );
  }
}
