/** @fileoverview Removes old image rows and files. */
import type {Crumb} from '../core/contracts/crumb.ts';
import type {ImageFiles} from '../core/contracts/images.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function removeFiles(
  files: ImageFiles,
  ids: readonly string[],
): Promise<number> {
  let removed = 0;
  for (const id of ids) {
    try {
      await files.remove(id);
      removed++;
    } catch (error) {
      console.error(`Could not remove image ${id}: ${messageOf(error)}`);
    }
  }
  return removed;
}

/** Removes expired images and returns the number of removed images. */
export async function cleanUpImages(options: {
  crumb: Crumb;
  files: ImageFiles;
  now: Date;
}): Promise<number> {
  const {crumb, files, now} = options;
  const expired = crumb.expiredImages(now);
  crumb.purgeImages(expired);
  const known = new Set(crumb.imageIds());
  let removed = await removeFiles(files, expired);

  let stored: {id: string; modified: Date}[] = [];
  try {
    stored = await files.list();
  } catch (error) {
    console.error(`Could not list image files: ${messageOf(error)}`);
  }
  const cutoffMs = now.getTime() - DAY_MS;
  const expiredIds = new Set(expired);
  const orphans = new Set<string>();
  for (const file of stored) {
    if (known.has(file.id) || expiredIds.has(file.id)) continue;
    if (file.modified.getTime() >= cutoffMs) continue;
    orphans.add(file.id);
  }
  removed += await removeFiles(files, [...orphans]);

  try {
    await files.removeTemporaryFiles(new Date(cutoffMs));
  } catch (error) {
    console.error(
      `Could not remove temporary image files: ${messageOf(error)}`,
    );
  }
  return removed;
}
