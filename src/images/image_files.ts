/** @fileoverview Image file storage. */
import {CrumbError} from '../core/contracts/errors.ts';
import type {ImageFiles} from '../core/contracts/images.ts';

const NOT_READY =
  'Image files are not ready. Send no images until the server has the image feature.';

/** Stores the full and preview image files in a folder. */
export class SharpImageFiles implements ImageFiles {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  async save(
    bytes: Uint8Array,
  ): Promise<{id: string; width: number; height: number; bytes: number}> {
    void bytes;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  async read(id: string, size: 'full' | 'preview'): Promise<Uint8Array | null> {
    void id;
    void size;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  async remove(id: string): Promise<void> {
    void id;
    throw new CrumbError('invalid_input', NOT_READY);
  }

  async list(): Promise<{id: string; modified: Date}[]> {
    throw new CrumbError('invalid_input', NOT_READY);
  }
}
