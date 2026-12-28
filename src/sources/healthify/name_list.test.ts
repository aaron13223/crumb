/** @fileoverview Tests for the hand-checked name-list loader. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {loadNameList} from './name_list.ts';

const TEST_ROOT = path.join(os.tmpdir(), 'crumb-test-tmp');
const tempDirs: string[] = [];

function tempYaml(contents: string): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'known-zero-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'known_zero.yaml');
  fs.writeFileSync(file, contents);
  return file;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('loadNameList', () => {
  it('loads a list of exact names', () => {
    expect(loadNameList(tempYaml('- Zephyr water\n- Zephyr soda\n'))).toEqual([
      'Zephyr water',
      'Zephyr soda',
    ]);
  });

  it.each([
    ['an empty list', '[]\n'],
    ['a blank name', '- "  "\n'],
    ['a non-string', '- 42\n'],
    ['a duplicate', '- Zephyr\n- zephyr\n'],
  ])('rejects %s', (_label, yaml) => {
    expect(() => loadNameList(tempYaml(yaml))).toThrow();
  });
});
