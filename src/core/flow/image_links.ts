/** @fileoverview Image links for flow answers and inputs. */
import type {ImageRef} from '../../schemas/images.ts';
import type {CrumbDeps} from './flow_types.ts';

/** One item with an ID that can have image links. */
export interface ImageTarget {
  readonly id: string;
}

/** Joins two image ID lists in order and removes repeats. */
export function mergeImageIds(
  first: readonly string[],
  second: readonly string[],
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const id of [...first, ...second]) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/** Adds stored images to a list of items with one lookup. */
export function fillImages<T extends ImageTarget>(
  deps: CrumbDeps,
  items: readonly T[],
): Array<T & {images: ImageRef[]}> {
  if (items.length === 0) return [];
  const byTarget = deps.images.forTargets(items.map(item => item.id));
  return items.map(item => ({
    ...item,
    images: byTarget.get(item.id) ?? [],
  }));
}

/** Adds stored images to one item with one lookup. */
export function fillImageItem<T extends ImageTarget>(
  deps: CrumbDeps,
  item: T,
): T & {images: ImageRef[]} {
  const images = deps.images.forTargets([item.id]).get(item.id) ?? [];
  return {...item, images};
}

/** Sets the full image list when the call sends image_ids. */
export function setImageIds(
  deps: CrumbDeps,
  targetId: string,
  imageIds: readonly string[] | undefined,
): void {
  if (imageIds === undefined) return;
  deps.images.setLinks(targetId, imageIds);
}

/** Copies source links to a copy when the call sends no image_ids. */
export function copyOrSetImageIds(
  deps: CrumbDeps,
  sourceId: string,
  targetId: string,
  imageIds: readonly string[] | undefined,
): void {
  if (imageIds !== undefined) {
    deps.images.setLinks(targetId, imageIds);
    return;
  }
  deps.images.copyLinks(sourceId, targetId);
}
