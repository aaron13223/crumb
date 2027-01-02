/** @fileoverview `copyEntries`: copy entries, exact versions, a meal or a day. */
import type {
  CopyEntriesInput,
  CopyEntriesOutput,
  LogEntry,
  WaterEntry,
} from '../../schemas/log.ts';
import type {Meal} from '../../schemas/common.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {EntryTime, StoredTime} from '../contracts/log.ts';
import {newId} from '../db/ids.ts';
import {madeBy} from '../log/made_by.ts';
import {duplicateNote} from './food_entries.ts';
import type {CrumbDeps} from './flow_types.ts';
import {imageNotes} from './go_back.ts';
import {fillImages} from './image_links.ts';
import {withItemPosition} from './item_position.ts';

/** Gives the time of each copy. `meal` is `null` for water. */
type TimeOf = (source: StoredTime, meal: Meal | null) => EntryTime;

/** One exact version that the call copies. */
interface Source {
  readonly id: string;
  readonly version: number;
  /** The `item` of `made_by` of its copy. */
  readonly item: number | null;
  readonly timeOf: TimeOf;
}

function isWater(id: string): boolean {
  return id.startsWith('water:');
}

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
 * The times of entries or one meal without a sent time. A copy to today is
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

/** The sent time, else the times of new entries. */
function entryTimes(
  deps: CrumbDeps,
  input: CopyEntriesInput,
  toDay: string,
): TimeOf {
  return input.eaten_at === undefined
    ? newTimes(deps, toDay)
    : sentTimes(input.eaten_at);
}

/** The present versions of the live entries of a meal or a day, in order. */
function sourcesOfDay(
  deps: CrumbDeps,
  input: CopyEntriesInput,
  fromDay: string,
  toDay: string,
): Source[] {
  const meal = input.from_meal;
  const wholeDay = meal === undefined;
  const food = deps.log
    .day(fromDay)
    .filter(entry => wholeDay || entry.meal === meal);
  const water = input.include_water && wholeDay ? deps.water.day(fromDay) : [];
  if (food.length === 0 && water.length === 0) {
    const mealText = wholeDay ? '' : ` for ${meal}`;
    throw new CrumbError(
      'not_found',
      `No live entries to copy from ${fromDay}${mealText}. Choose another day or meal.`,
    );
  }
  const moved = movedTimes(deps, fromDay, toDay);
  // In a full day copy, a sent time is for the food. The water moves.
  const foodTimes =
    wholeDay && input.eaten_at === undefined
      ? moved
      : entryTimes(deps, input, toDay);
  const source =
    (timeOf: TimeOf) =>
    ({id, version}: LogEntry | WaterEntry): Source => ({
      id,
      version,
      item: null,
      timeOf,
    });
  return [...food.map(source(foodTimes)), ...water.map(source(moved))];
}

/** Turns the choice of the call into a list of exact versions. */
function sourcesOf(
  deps: CrumbDeps,
  input: CopyEntriesInput,
  toDay: string,
): Source[] {
  if (input.from_day !== undefined) {
    return sourcesOfDay(deps, input, input.from_day, toDay);
  }
  const timeOf = entryTimes(deps, input, toDay);
  if (input.entries !== undefined) {
    return input.entries.map(({id, version}, item) => ({
      id,
      version,
      item,
      timeOf,
    }));
  }
  // The schema makes sure that entry_id is here.
  const id = input.entry_id ?? '';
  const {version} = isWater(id) ? deps.water.get(id) : deps.log.get(id);
  return [{id, version, item: 0, timeOf}];
}

/**
 * Writes a copy of each exact version. This is the only code that copies
 * entries.
 */
function copyVersions(
  deps: CrumbDeps,
  input: CopyEntriesInput,
  toDay: string,
  sources: readonly Source[],
): Omit<CopyEntriesOutput, 'day'> {
  const entries: LogEntry[] = [];
  const water: WaterEntry[] = [];
  const notes = new Set<string>();
  // Entries of one old group get one new group.
  const groups = new Map<string, string>();
  const newGroup = (old: string | null): string => {
    const known = old === null ? undefined : groups.get(old);
    const group = known ?? newId('group');
    if (old !== null) groups.set(old, group);
    return group;
  };

  const copyWater = ({id, version, item, timeOf}: Source): void => {
    const source = deps.water.readVersion(id, version);
    water.push(
      deps.water.add({
        ...source,
        ...timeOf(source, null),
        food_day: toDay,
        made_by: madeBy(input.repeat_key, item),
      }),
    );
  };

  const copyFood = ({id, version, item, timeOf}: Source): void => {
    const {entry, image_ids} = deps.log.readVersion(id, version);
    const meal = input.to_meal ?? entry.meal;
    const added = deps.log.add([
      {
        ...entry,
        ...timeOf(entry, meal),
        food_day: toDay,
        meal,
        log_group: newGroup(entry.log_group),
        made_by: madeBy(input.repeat_key, item),
      },
    ]);
    for (const copy of added) {
      for (const note of imageNotes(
        copy.id,
        deps.images.relink(copy.id, image_ids),
      )) {
        notes.add(note);
      }
    }
    entries.push(...added);
    // A copy onto the day and meal of its live original can be a mistake.
    const present = deps.log.get(id);
    if (
      input.repeat_key === undefined &&
      !present.deleted &&
      present.food_day === toDay &&
      present.meal === meal
    ) {
      notes.add(duplicateNote(id));
    }
  };

  sources.forEach((source, index) => {
    const copy = (): void =>
      isWater(source.id) ? copyWater(source) : copyFood(source);
    if (input.entries === undefined) copy();
    else withItemPosition(index, copy, 'entries');
  });
  return {entries, water, notes: [...notes]};
}

/** Copies stored values to another day, using RepeatKeys when asked. */
export function copyEntries(
  deps: CrumbDeps,
  input: CopyEntriesInput,
): CopyEntriesOutput {
  return deps.repeatKeys.run('copy_entries', input.repeat_key, input, () =>
    deps.atomic(() => {
      const toDay = input.to_day ?? deps.rules.today();
      const sources = sourcesOf(deps, input, toDay);
      const {entries, water, notes} = copyVersions(deps, input, toDay, sources);
      return {
        entries: fillImages(deps, entries),
        water,
        notes,
        day: deps.history.day(toDay),
      };
    }),
  );
}
