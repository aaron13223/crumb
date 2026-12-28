import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import type {InputFile} from '../core/contracts/catalog.ts';
import {hashInputFiles} from './source_hash.ts';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-source-hash-'));
  dirs.push(dir);
  return dir;
}

function writeFile(dir: string, name: string, bytes: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('hashInputFiles', () => {
  it('does not change with the order of the files or their folders', () => {
    const first = tempDir();
    const second = tempDir();
    const firstFiles: InputFile[] = [
      {name: 'a/food.csv', path: writeFile(first, 'food.csv', 'alpha')},
      {name: 'b/nutrient.csv', path: writeFile(first, 'nutrient.csv', 'beta')},
    ];
    const secondFiles: InputFile[] = [
      {name: 'b/nutrient.csv', path: writeFile(second, 'nutrient.csv', 'beta')},
      {name: 'a/food.csv', path: writeFile(second, 'food.csv', 'alpha')},
    ];
    expect(hashInputFiles(firstFiles)).toBe(hashInputFiles(secondFiles));
    expect(hashInputFiles([...firstFiles].reverse())).toBe(
      hashInputFiles(firstFiles),
    );
  });

  it('changes with the name, the bytes or the size of a file', () => {
    const dir = tempDir();
    const file = writeFile(dir, 'a.txt', 'abcd');
    const base = hashInputFiles([{name: 'food.csv', path: file}]);
    expect(hashInputFiles([{name: 'other.csv', path: file}])).not.toBe(base);

    const changed = writeFile(dir, 'b.txt', 'abce');
    expect(hashInputFiles([{name: 'food.csv', path: changed}])).not.toBe(base);

    const larger = writeFile(dir, 'c.txt', 'abcde');
    expect(hashInputFiles([{name: 'food.csv', path: larger}])).not.toBe(base);
  });

  it('hashes an empty list', () => {
    expect(hashInputFiles([])).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });
});
