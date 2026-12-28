/** @fileoverview The one error type that core code throws on purpose. */

/** Error codes that a client can act on. */
export const ERROR_CODES = [
  'invalid_input',
  'not_found',
  'deleted',
  'version_conflict',
  'repeat_conflict',
  'yield_required',
  'circular_recipe',
  'meal_required',
  'use_log_water',
  'slug_conflict',
  'unknown_unit',
  'catalog_missing',
] as const;

/** One of `ERROR_CODES`. */
export type ErrorCode = (typeof ERROR_CODES)[number];

/** HTTP status of each error code, for the REST layer. */
export const ERROR_STATUS = {
  invalid_input: 400,
  not_found: 404,
  deleted: 409,
  version_conflict: 409,
  repeat_conflict: 409,
  yield_required: 422,
  circular_recipe: 422,
  meal_required: 422,
  use_log_water: 422,
  slug_conflict: 409,
  unknown_unit: 422,
  catalog_missing: 503,
} as const satisfies Record<ErrorCode, number>;

/** The message must say how to correct the call. Clients show it as is. */
export class CrumbError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;

  constructor(code: ErrorCode, message: string, details: unknown = null) {
    super(message);
    this.name = 'CrumbError';
    this.code = code;
    this.details = details;
  }
}
