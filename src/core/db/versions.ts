/** @fileoverview The version check that all items with a version share. */
import {CrumbError} from '../contracts/errors.ts';

/**
 * Throws `version_conflict` if the client sent a version that is not the
 * present one. Without a sent version, there is no check.
 */
export function checkVersion(
  label: string,
  present: number,
  sent: number | undefined,
): void {
  if (sent === undefined || sent === present) return;
  throw new CrumbError(
    'version_conflict',
    `${label} is at version ${present}. You sent ${sent}. Read it again.`,
    {version: present},
  );
}
