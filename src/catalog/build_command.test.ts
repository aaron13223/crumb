import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import Database from 'better-sqlite3';
import {afterEach, describe, expect, it} from 'vitest';

const TEST_ROOT = path.join(os.tmpdir(), 'crumb-test-tmp');
const COMMAND = path.join(import.meta.dirname, 'build_command.ts');
const tempDirs: string[] = [];

function tempDir(): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'build-command-'));
  tempDirs.push(dir);
  return dir;
}

function makeFoodFile(dir: string, prefix = 'demo'): string {
  const file = path.join(dir, `${prefix}.jsonl`);
  const foods = [
    {food_key: `${prefix}:1`, name: 'Test Rice', nutrients: {kcal: 130}},
    {food_key: `${prefix}:2`, name: 'Test Water'},
    {food_key: `${prefix}:3`, name: 'Test Block', blocked: true},
  ];
  fs.writeFileSync(file, foods.map(food => JSON.stringify(food)).join('\n'));
  return file;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('catalog build command', () => {
  it('builds into --dir and prints the report counts', () => {
    const dir = tempDir();
    const source = makeFoodFile(dir);
    const catalogDir = path.join(dir, 'catalog');
    const result = spawnSync(
      process.execPath,
      [COMMAND, '--db', source, '--dir', catalogDir],
      {encoding: 'utf8'},
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    const report = JSON.parse(result.stdout) as {
      file: string;
      foods: number;
      counts: {demo: Record<string, number>};
    };
    expect(report.foods).toBe(3);
    expect(report.counts.demo).toEqual({foods: 3, blocked: 1, no_kcal: 2});
    expect(fs.existsSync(path.join(catalogDir, report.file))).toBe(true);
    expect(
      JSON.parse(
        fs.readFileSync(path.join(catalogDir, 'current.json'), 'utf8'),
      ),
    ).toEqual({file: report.file});
  });

  it('uses ./var/catalog by default', () => {
    const dir = tempDir();
    const source = makeFoodFile(dir);
    const result = spawnSync(process.execPath, [COMMAND, '--db', source], {
      cwd: dir,
      encoding: 'utf8',
      // The folder of a real installation must not be used here.
      env: {...process.env, CRUMB_DATA_DIR: undefined},
    });
    expect(result.status).toBe(0);
    expect(
      fs.existsSync(path.join(dir, 'var', 'catalog', 'current.json')),
    ).toBe(true);
  });

  it('fails with a clear error when there is no source', () => {
    const result = spawnSync(process.execPath, [COMMAND], {encoding: 'utf8'});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage:');
  });

  it('refuses two databases with the same prefix', () => {
    const file = makeFoodFile(tempDir());
    const result = spawnSync(
      process.execPath,
      [COMMAND, '--db', file, '--db', file],
      {encoding: 'utf8'},
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('prefix "demo"');
  });

  it('fails when the source file does not exist', () => {
    const dir = tempDir();
    const result = spawnSync(
      process.execPath,
      [
        COMMAND,
        '--db',
        path.join(dir, 'missing.jsonl'),
        '--dir',
        path.join(dir, 'catalog'),
      ],
      {encoding: 'utf8'},
    );
    expect(result.status).toBe(1);
    expect(result.stderr).not.toBe('');
  });
});
