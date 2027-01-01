/** @fileoverview `copyEntries`: copy one entry, a meal or a whole day. */
import type {
  CopyEntriesInput,
  CopyEntriesOutput,
  LogEntry,
} from '../../schemas/log.ts';
import type {Meal} from '../../schemas/common.ts';
import type {EntryTime, StoredTime} from '../contracts/log.ts';
import {duplicateNote} from './food_entries.ts';
import type {CrumbDeps} from './flow_types.ts';
import {fillImages} from './image_links.ts';

function kindOfId(id: string): string {
  const colon = id.indexOf(':');
  return colon < 0 ? '' : id.slice(0, colon);
}

function copyLinksToCopies(
  deps: CrumbDeps,
  sources: readonly LogEntry[],
  copies: readonly LogEntry[],
): void {
  const count = Math.min(sources.length, copies.length);
  for (let index = 0; index < count; index += 1) {
    const source = sources[index];
    const target = copies[index];
    if (source === undefined || target === undefined) continue;
    deps.images.copyLinks(source.id, target.id);
  }
}

/** Gives the time of each copy. `meal` is `null` for water. */
type TimeOf = (source: StoredTime, meal: Meal | null) => EntryTime;

function usualTime(
  deps: CrumbDeps,
  toDay: string,
  meal: Meal | null,
): EntryTime {
  return {
    eaten_at: deps.rules.usualTime(toDay, meal),
    time_assumed: true,
  };
}

/**
 * The times of one entry or one meal without a sent time. A copy to today is
 * logged now. A copy to a different day gets the usual time.
 */
function newTimes(deps: CrumbDeps, toDay: string): TimeOf {
  const present = deps.rules.resolveDay({food_day: toDay}).eaten_at;
  return (_source, meal) =>
    present === null
      ? usualTime(deps, toDay, meal)
      : {eaten_at: present, time_assumed: false};
}

/**
 * The times of a full day. An exact time keeps its clock time. A usual time
 * becomes the usual time of the new day and meal.
 */
function movedTimes(deps: CrumbDeps, fromDay: string, toDay: string): TimeOf {
  return (source, meal) =>
    source.eaten_at === null || source.time_assumed
      ? usualTime(deps, toDay, meal)
      : {
          eaten_at: deps.rules.moveTime(source.eaten_at, fromDay, toDay),
          time_assumed: false,
        };
}

function sentTimes(eatenAt: string): TimeOf {
  return () => ({eaten_at: eatenAt, time_assumed: false});
}

function copySingle(
  deps: CrumbDeps,
  input: CopyEntriesInput,
  toDay: string,
): CopyEntriesOutput {
  const id = input.entry_id ?? '';
  const timeOf =
    input.eaten_at === undefined
      ? newTimes(deps, toDay)
      : sentTimes(input.eaten_at);
  if (kindOfId(id) === 'water') {
    const source = deps.water.get(id);
    const copied = deps.water.copy(id, toDay, timeOf(source, null));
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
    time_of: timeOf,
  });
  copyLinksToCopies(deps, [source], entries);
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
  const moved = movedTimes(deps, fromDay, toDay);
  let entries: LogEntry[];
  if (sourceEntries.length === 0 && waterSource.length > 0) {
    entries = [];
  } else {
    let timeOf = wholeDay ? moved : newTimes(deps, toDay);
    if (input.eaten_at !== undefined) timeOf = sentTimes(input.eaten_at);
    entries = deps.log.copy({
      from_day: fromDay,
      ...(input.from_meal === undefined ? {} : {from_meal: input.from_meal}),
      to_day: toDay,
      ...(input.to_meal === undefined ? {} : {to_meal: input.to_meal}),
      time_of: timeOf,
    });
    copyLinksToCopies(deps, sourceEntries, entries);
  }
  // In a full day copy, a sent time is for the food. The water moves.
  const water =
    waterSource.length > 0
      ? deps.water.copyDay(fromDay, toDay, source => moved(source, null))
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
  return deps.repeatKeys.run('copy_entries', input.repeat_key, input, () =>
    deps.atomic(() => {
      const toDay = input.to_day ?? deps.rules.today();
      const output =
        input.entry_id === undefined
          ? copyWholeOrMeal(deps, input, toDay)
          : copySingle(deps, input, toDay);
      return {...output, entries: fillImages(deps, output.entries)};
    }),
  );
}
