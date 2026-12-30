/** @fileoverview `setDay`: store a day status. Owner: L1. */
import type {SetDayInput, SetDayOutput} from '../../schemas/log.ts';
import type {CrumbDeps} from './flow_types.ts';

/** Stores or clears the status of a food day, and returns what applies. */
export function setDay(_deps: CrumbDeps, _input: SetDayInput): SetDayOutput {
  throw new Error('not ready');
}
