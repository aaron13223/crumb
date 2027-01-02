/** @fileoverview `to_version` of `updateEntry`: go back to an old version. */
import type {UpdateEntryInput, UpdateEntryOutput} from '../../schemas/log.ts';
import {CrumbError} from '../contracts/errors.ts';
import type {CrumbDeps} from './flow_types.ts';
import {fillImageItem} from './image_links.ts';

/** The only fields that can go with `to_version`. */
const ALLOWED = new Set(['id', 'to_version', 'version', 'repeat_key']);

function refuseOtherFields(input: UpdateEntryInput): void {
  const others = Object.entries(input)
    .filter(([name, value]) => value !== undefined && !ALLOWED.has(name))
    .map(([name]) => name);
  if (others.length === 0) return;
  throw new CrumbError(
    'invalid_input',
    `Only id, version and repeat_key can go with to_version. Remove ${others.join(', ')}.`,
  );
}

function daySummaries(
  deps: CrumbDeps,
  oldDay: string,
  newDay: string,
): UpdateEntryOutput['days'] {
  const days = oldDay === newDay ? [oldDay] : [oldDay, newDay];
  return days.map(day => deps.history.day(day));
}

/** The notes about the images that `relink` linked to an entry. */
export function imageNotes(
  entryId: string,
  links: {deleted: string[]; gone: string[]},
): string[] {
  return [
    ...links.deleted.map(
      id =>
        `${id} is deleted. It is linked to ${entryId}, and it stays hidden until you restore it.`,
    ),
    ...links.gone.map(
      id => `${id} is gone. ${entryId} does not have this image.`,
    ),
  ];
}

/**
 * Writes the content of an old version as a new change. It does not change a
 * learned food name. The caller runs it in one transaction.
 */
export function goBack(
  deps: CrumbDeps,
  input: UpdateEntryInput,
  toVersion: number,
): UpdateEntryOutput {
  refuseOtherFields(input);
  const {id, version} = input;
  if (id.startsWith('water:')) {
    const oldDay = deps.water.get(id).food_day;
    deps.water.goBack(id, toVersion, version);
    const water = deps.water.get(id);
    return {
      entry: null,
      water,
      notes: [],
      days: daySummaries(deps, oldDay, water.food_day),
    };
  }
  const oldDay = deps.log.get(id).food_day;
  const imageIds = deps.log.goBack(id, toVersion, version);
  const links = deps.images.relink(id, imageIds);
  const entry = fillImageItem(deps, deps.log.get(id));
  return {
    entry,
    water: null,
    notes: imageNotes(id, links),
    days: daySummaries(deps, oldDay, entry.food_day),
  };
}
