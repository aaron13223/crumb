/** @fileoverview `setDay`: store a day status. Owner: L1. */
import type {SetDayInput, SetDayOutput} from '../../schemas/log.ts';
import type {CrumbDeps} from './flow_types.ts';

/** Stores or clears the status of a food day, and returns what applies. */
export function setDay(deps: CrumbDeps, input: SetDayInput): SetDayOutput {
  return deps.atomic(() => {
    deps.days.set(input.food_day, input.status);
    return {
      food_day: input.food_day,
      status: deps.days.get(input.food_day),
      entry_count: deps.log.day(input.food_day).length,
    };
  });
}
