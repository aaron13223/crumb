/** @fileoverview `logWater`: resolve the day, add water and return day totals. */
import type {LogWaterInput, LogWaterOutput} from '../../schemas/log.ts';
import {madeBy} from '../log/made_by.ts';
import type {CrumbDeps} from './flow_types.ts';

/** Adds one water entry through RepeatKeys and returns the day totals. */
export function logWater(
  deps: CrumbDeps,
  input: LogWaterInput,
): LogWaterOutput {
  return deps.repeatKeys.run('log_water', input.repeat_key, input, () => {
    const when = deps.rules.resolveDay(input);
    const ml = deps.water.toMl(input.amount, input.unit);
    const usual = when.eaten_at === null;
    const entry = deps.water.add({
      food_day: when.food_day,
      eaten_at: when.eaten_at ?? deps.rules.usualTime(when.food_day, null),
      time_assumed: usual,
      ml,
      exact_words: input.exact_words ?? null,
      made_by: madeBy(input.repeat_key, 0),
    });
    return {
      entry,
      assumed: usual ? [...when.assumed, 'eaten_at' as const] : when.assumed,
      notes: [],
      day: deps.history.day(when.food_day),
    };
  });
}
