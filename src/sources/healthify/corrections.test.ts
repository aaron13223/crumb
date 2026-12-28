/** @fileoverview Tests for the Healthify corrections loader. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {loadCorrections} from './corrections.ts';

const TEST_ROOT = path.join(os.tmpdir(), 'crumb-test-tmp');
const tempDirs: string[] = [];

function tempYaml(contents: string): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'corrections-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'corrections.yaml');
  fs.writeFileSync(file, contents);
  return file;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('loadCorrections', () => {
  it('loads block, values and remove_names entries with reasons', () => {
    const file = tempYaml(
      [
        'hme:900001:',
        '  block: true',
        '  reason: "Not a real food"',
        'hme:900002:',
        '  values:',
        '    kcal: 120',
        '    protein_g: 7',
        '  reason: "Incorrect kcal"',
        'hme:900003:',
        '  remove_names:',
        '    - "Cooked Testgrain"',
        '  reason: "Dry food"',
        '',
      ].join('\n'),
    );
    const corrections = loadCorrections(file);
    expect(corrections['hme:900001']).toEqual({
      block: true,
      reason: 'Not a real food',
    });
    expect(corrections['hme:900002']?.values).toEqual({
      kcal: 120,
      protein_g: 7,
    });
    expect(corrections['hme:900003']?.remove_names).toEqual([
      'Cooked Testgrain',
    ]);
  });

  it.each([
    ['a missing reason', 'hme:900001:\n  block: true\n'],
    [
      'two actions',
      'hme:900001:\n  block: true\n  remove_names: [Testgrain]\n  reason: x\n',
    ],
    ['a non-hme key', 'usda:1:\n  block: true\n  reason: x\n'],
    ['an empty name list', 'hme:900001:\n  remove_names: []\n  reason: x\n'],
    ['a negative value', 'hme:900001:\n  values:\n    kcal: -1\n  reason: x\n'],
  ])('rejects %s', (_label, yaml) => {
    expect(() => loadCorrections(tempYaml(yaml))).toThrow();
  });

  it('rejects a missing file', () => {
    expect(() =>
      loadCorrections(path.join(TEST_ROOT, 'does-not-exist.yaml')),
    ).toThrow();
  });
});
