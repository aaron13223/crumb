import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import Database from 'better-sqlite3';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {runBuild} from './build_command.ts';

const TEST_ROOT = path.join(os.tmpdir(), 'crumb-test-tmp');
const COMMAND = path.join(import.meta.dirname, 'build_command.ts');
const tempDirs: string[] = [];
const missingKeysState = vi.hoisted(() => ({failure: null as Error | null}));

vi.mock('./missing_keys.ts', () => ({
  findMissingKeys: () => {
    if (missingKeysState.failure !== null) throw missingKeysState.failure;
    return null;
  },
}));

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
    expect(result.status, result.stderr).toBe(0);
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
    // An empty data folder, so that the test never builds the real catalog.
    const result = spawnSync(process.execPath, [COMMAND], {
      encoding: 'utf8',
      env: {...process.env, CRUMB_DATA_DIR: tempDir()},
    });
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

  it('builds from sources.yaml in the data folder by default', () => {
    const work = tempDir();
    const dataDir = path.join(work, 'data');
    fs.mkdirSync(dataDir);
    const food = makeFoodFile(dataDir);
    fs.writeFileSync(
      path.join(dataDir, 'sources.yaml'),
      [
        'sources:',
        '  - type: food_file',
        `    path: ${path.basename(food)}`,
        '',
      ].join('\n'),
    );
    const catalogDir = path.join(dataDir, 'catalog');
    const result = spawnSync(process.execPath, [COMMAND, '--dir', catalogDir], {
      cwd: work,
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    const report = JSON.parse(result.stdout) as {
      file: string;
      foods: number;
      counts: Record<string, Record<string, number>>;
    };
    expect(report.foods).toBe(3);
    expect(report.counts['demo']).toEqual({foods: 3, blocked: 1, no_kcal: 2});
    expect(fs.existsSync(path.join(catalogDir, report.file))).toBe(true);
  });

  it('reads a different list from --sources', () => {
    const work = tempDir();
    const dataDir = path.join(work, 'data');
    fs.mkdirSync(dataDir);
    const food = makeFoodFile(dataDir);
    const listDir = path.join(work, 'config');
    fs.mkdirSync(listDir);
    const list = path.join(listDir, 'my-sources.yaml');
    fs.writeFileSync(
      list,
      [
        'sources:',
        '  - type: food_file',
        `    path: ../data/${path.basename(food)}`,
        '',
      ].join('\n'),
    );
    const catalogDir = path.join(dataDir, 'catalog');
    const result = spawnSync(
      process.execPath,
      [COMMAND, '--sources', list, '--dir', catalogDir],
      {cwd: work, encoding: 'utf8'},
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({foods: 3});
  });

  it('refuses --sources together with an old source option', () => {
    const work = tempDir();
    const food = makeFoodFile(work);
    const list = path.join(work, 'sources.yaml');
    fs.writeFileSync(
      list,
      'sources:\n  - type: food_file\n    path: foods.jsonl\n',
    );
    const result = spawnSync(
      process.execPath,
      [COMMAND, '--sources', list, '--db', food],
      {cwd: work, encoding: 'utf8'},
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--sources.*--db|--db.*--sources/);
  });

  it('ignores sources.yaml when an old source option is given', () => {
    const work = tempDir();
    const dataDir = path.join(work, 'data');
    fs.mkdirSync(dataDir);
    const food = makeFoodFile(dataDir);
    fs.writeFileSync(path.join(dataDir, 'sources.yaml'), 'not: [valid');
    const result = spawnSync(
      process.execPath,
      [COMMAND, '--db', food, '--dir', path.join(dataDir, 'catalog')],
      {cwd: work, encoding: 'utf8'},
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('shows the usage and the expected list path when no source exists', () => {
    const work = tempDir();
    const dataDir = path.join(work, 'data');
    const result = spawnSync(process.execPath, [COMMAND], {
      cwd: work,
      encoding: 'utf8',
      env: {...process.env, CRUMB_DATA_DIR: dataDir},
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage:');
    expect(result.stderr).toContain(path.join(dataDir, 'sources.yaml'));
  });

  it('prints the build report when findMissingKeys fails', () => {
    const work = tempDir();
    const food = makeFoodFile(work);
    const catalogDir = path.join(work, 'catalog');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    missingKeysState.failure = new Error('Test missing key problem.');
    try {
      runBuild(['--db', food, '--dir', catalogDir]);
    } finally {
      missingKeysState.failure = null;
    }
    const reportText = log.mock.calls
      .map(call => call.map(String).join(' '))
      .join('\n');
    const problemText = error.mock.calls
      .map(call => call.map(String).join(' '))
      .join('\n');
    log.mockRestore();
    error.mockRestore();
    const report = JSON.parse(reportText) as {
      foods: number;
      missingKeys: unknown;
    };
    expect(report.foods).toBe(3);
    expect(report.missingKeys).toBeNull();
    expect(problemText).toContain('Test missing key problem.');
    expect(process.exitCode ?? 0).toBe(0);
  });
});
