/** @fileoverview `logWater`: resolve the day, add water and return day totals. */
import type {LogWaterInput, LogWaterOutput} from '../../schemas/log.ts';
import type {CrumbDeps} from './flow_types.ts';

/** Adds one water entry through RepeatKeys and returns the day totals. */
export function logWater(
  deps: CrumbDeps,
  input: LogWaterInput,
): LogWaterOutput {
  return deps.repeatKeys.run(input.repeat_key, input, () => {
    const when = deps.rules.resolveDay(input);
    const ml = deps.water.toMl(input.amount, input.unit);
    const entry = deps.water.add({
      food_day: when.food_day,
      eaten_at: when.eaten_at,
      ml,
      exact_words: input.exact_words ?? null,
    });
    return {
      entry,
      assumed: when.assumed,
      notes: [],
      day: deps.history.day(when.food_day),
    };
  });
}
