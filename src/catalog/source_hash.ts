/** @fileoverview One SHA-256 for all input files of a source. */
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import type {InputFile} from '../core/contracts/catalog.ts';

const CHUNK_BYTES = 1024 * 1024;

/**
 * Hashes the name, size and bytes of each file, in the order of the names. The
 * folder of a file does not change the hash.
 */
export function hashInputFiles(files: readonly InputFile[]): string {
  const hash = createHash('sha256');
  const sorted = [...files].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const buffer = Buffer.alloc(CHUNK_BYTES);
  for (const file of sorted) {
    const handle = fs.openSync(file.path, 'r');
    try {
      hash.update(
        `${JSON.stringify(file.name)} ${fs.fstatSync(handle).size}\n`,
      );
      for (;;) {
        const read = fs.readSync(handle, buffer, 0, CHUNK_BYTES, null);
        if (read === 0) break;
        hash.update(buffer.subarray(0, read));
      }
    } finally {
      fs.closeSync(handle);
    }
  }
  return hash.digest('hex');
}
