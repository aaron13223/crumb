/** @fileoverview `copyEntries`: copy one entry, a meal or a whole day. */
import type {
  CopyEntriesInput,
  CopyEntriesOutput,
  LogEntry,
} from '../../schemas/log.ts';
import {duplicateNote} from './food_entries.ts';
import type {CrumbDeps} from './flow_types.ts';

function kindOfId(id: string): string {
  const colon = id.indexOf(':');
  return colon < 0 ? '' : id.slice(0, colon);
}

function copySingle(
  deps: CrumbDeps,
  input: CopyEntriesInput,
  toDay: string,
  eatenAt: string | null,
): CopyEntriesOutput {
  const id = input.entry_id ?? '';
  if (kindOfId(id) === 'water') {
    const copied = deps.water.copy(id, toDay, eatenAt);
    return {
      entries: [],
      water: [copied],
      notes: [],
      day: deps.history.day(toDay),
    };
  }
  const source = deps.log.get(id);
  const targetMeal = input.to_meal ?? source.meal;
  const entries = deps.log.copy({
    entry_id: id,
    to_day: toDay,
    ...(input.to_meal === undefined ? {} : {to_meal: input.to_meal}),
    eaten_at: eatenAt,
  });
  const notes =
    input.repeat_key === undefined &&
    toDay === source.food_day &&
    targetMeal === source.meal
      ? [duplicateNote(source.id)]
      : [];
  return {entries, water: [], notes, day: deps.history.day(toDay)};
}

function copyWholeOrMeal(
  deps: CrumbDeps,
  input: CopyEntriesInput,
  toDay: string,
  eatenAt: string | null,
): CopyEntriesOutput {
  const fromDay = input.from_day ?? '';
  const wholeDay = input.from_meal === undefined;
  const sourceEntries = deps.log
    .day(fromDay)
    .filter(
      entry => input.from_meal === undefined || entry.meal === input.from_meal,
    );
  const waterSource =
    input.include_water && wholeDay ? deps.water.day(fromDay) : [];
  const moveTime = wholeDay
    ? (oldEatenAt: string): string | null =>
        deps.rules.moveTime(oldEatenAt, fromDay, toDay)
    : undefined;
  let entries: LogEntry[];
  if (sourceEntries.length === 0 && waterSource.length > 0) {
    entries = [];
  } else {
    entries = deps.log.copy({
      from_day: fromDay,
      ...(input.from_meal === undefined ? {} : {from_meal: input.from_meal}),
      to_day: toDay,
      ...(input.to_meal === undefined ? {} : {to_meal: input.to_meal}),
      eaten_at: eatenAt,
      ...(input.eaten_at === undefined && moveTime !== undefined
        ? {move_time: moveTime}
        : {}),
    });
  }
  const water =
    waterSource.length > 0 && moveTime !== undefined
      ? deps.water.copyDay(fromDay, toDay, moveTime)
      : [];
  const notes: string[] = [];
  if (input.repeat_key === undefined) {
    for (const source of sourceEntries) {
      const targetMeal = input.to_meal ?? source.meal;
      if (toDay === source.food_day && targetMeal === source.meal) {
        notes.push(duplicateNote(source.id));
      }
    }
  }
  return {entries, water, notes, day: deps.history.day(toDay)};
}

/** Copies stored values to another day, using RepeatKeys when asked. */
export function copyEntries(
  deps: CrumbDeps,
  input: CopyEntriesInput,
): CopyEntriesOutput {
  return deps.repeatKeys.run(input.repeat_key, input, () => {
    const toDay = input.to_day ?? deps.rules.today();
    const wholeDay =
      input.entry_id === undefined &&
      input.from_day !== undefined &&
      input.from_meal === undefined;
    if (wholeDay) {
      return copyWholeOrMeal(deps, input, toDay, input.eaten_at ?? null);
    }
    const resolved = deps.rules.resolveDay({
      food_day: toDay,
      ...(input.eaten_at === undefined ? {} : {eaten_at: input.eaten_at}),
    });
    if (input.entry_id !== undefined) {
      return copySingle(deps, input, toDay, resolved.eaten_at);
    }
    return copyWholeOrMeal(deps, input, toDay, resolved.eaten_at);
  });
}
