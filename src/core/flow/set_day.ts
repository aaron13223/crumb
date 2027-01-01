/** @fileoverview `setDay`: store a day status. */
import type {SetDayInput, SetDayOutput} from '../../schemas/log.ts';
import type {CrumbDeps} from './flow_types.ts';

/** Stores or clears the status of a food day, and returns what applies. */
export function setDay(deps: CrumbDeps, input: SetDayInput): SetDayOutput {
  return deps.repeatKeys.run('set_day', input.repeat_key, input, () => {
    const version = deps.days.set(input.food_day, input.status, input.version);
    return {
      food_day: input.food_day,
      status: deps.days.get(input.food_day),
      version,
      entry_count: deps.log.day(input.food_day).length,
    };
  });
}
