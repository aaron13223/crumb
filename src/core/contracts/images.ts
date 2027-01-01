/** @fileoverview Contracts for image rows and image files. */
import type {Image, ImageRef} from '../../schemas/images.ts';

/** Values of a new image. */
export interface NewImage {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly caption: string | null;
}

/** The repeat key of one upload. */
export interface ImageRepeat {
  readonly repeat_key: string;
  /** SHA-256 hash of the uploaded bytes. The same key for other bytes is a conflict. */
  readonly content_hash: string;
}

/** Rows and links of images. Synchronous. It does not touch files. */
export interface ImageService {
  /** Adds one image row. */
  add(image: NewImage): Image;
  /** Also returns a deleted image. Throws `not_found`. */
  get(id: string): Image;
  /** Throws `deleted` for a deleted image. */
  setCaption(id: string, caption: string | null): Image;
  /** Returns false when the image was already deleted. */
  remove(id: string): boolean;
  /** Returns false when the image was not deleted. */
  restore(id: string): boolean;
  /** Replaces the full list of a target. Throws `not_found` or `deleted` for a bad image that is not already linked. */
  setLinks(targetId: string, imageIds: readonly string[]): void;
  /**
   * Replaces the full list of a target with an old list. Links also a deleted
   * image, which stays hidden. Leaves out an image that is gone. Returns the
   * IDs of both kinds.
   */
  relink(
    targetId: string,
    imageIds: readonly string[],
  ): {deleted: string[]; gone: string[]};
  /** Links of each target in order, without deleted images. A target with no image has an empty list. */
  forTargets(targetIds: readonly string[]): Map<string, ImageRef[]>;
  /** Copies the links of one target to another target. */
  copyLinks(fromId: string, toId: string): void;
  /** Starts the 24 hours of an image again. It does not change a deleted image. */
  keep(id: string): void;
  /**
   * IDs that cleanup must remove at `now`. These are images with no use and no
   * change for 24 hours, and images that were deleted more than 30 days ago.
   * A link and an old version of an entry are each a use.
   */
  expired(now: Date): string[];
  /** Deletes rows, links and upload keys. The caller deletes the files after this. */
  purge(ids: readonly string[]): void;
  /** Every image ID that has a row, also a deleted one. */
  ids(): string[];
}

/** Converts and stores image files. Asynchronous. It is outside of the core. */
export interface ImageFiles {
  /** Converts the bytes, writes both files, then gives the values for the row. Throws CrumbError `invalid_input` for bad bytes. */
  save(
    bytes: Uint8Array,
  ): Promise<{id: string; width: number; height: number; bytes: number}>;
  /** null if the file does not exist. */
  read(id: string, size: 'full' | 'preview'): Promise<Uint8Array | null>;
  /** Removes both files of one image. */
  remove(id: string): Promise<void>;
  /** Stored IDs with the time of the file. */
  list(): Promise<{id: string; modified: Date}[]>;
  /** Removes what an interrupted upload left, if it is older than `cutoff`. */
  removeTemporaryFiles(cutoff: Date): Promise<void>;
}
