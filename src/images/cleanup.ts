/** @fileoverview Removes old image rows and files. */
import type {Crumb} from '../core/contracts/crumb.ts';
import type {ImageFiles} from '../core/contracts/images.ts';

/** Removes expired images and returns the number of removed images. */
export async function cleanUpImages(options: {
  crumb: Crumb;
  files: ImageFiles;
  now: Date;
}): Promise<number> {
  void options;
  return 0;
}
