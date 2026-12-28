/** @fileoverview Tests for the catalog build lock, in one process and across two. */
import {spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach, describe, expect, it} from 'vitest';
import {FIXTURE_FOODS} from '../../tests/fixtures/catalog.ts';
import type {CatalogSource} from '../core/contracts/catalog.ts';
import {buildCatalog} from './build_catalog.ts';
import {takeBuildLock} from './build_lock.ts';

const TEST_ROOT = path.join(os.tmpdir(), 'crumb-test-tmp');
const tempDirs: string[] = [];
const ROOT = path.resolve(import.meta.dirname, '../..');

function tempDir(): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'catalog-lock-'));
  tempDirs.push(dir);
  return dir;
}

function demoSource(): CatalogSource {
  const food = FIXTURE_FOODS[0];
  if (food === undefined) throw new Error('Missing fixture food.');
  return {
    info: {
      type: 'food_file',
      name: 'Invented demo',
      version: null,
      license: null,
      attribution: null,
      url: null,
    },
    importer: {
      source: 'demo',
      inputFiles: () => [],
      foods: () => [food],
      counts: () => ({foods: 1}),
    },
  };
}

function waitForLock(child: ChildProcess, stderr: () => string): Promise<void> {
  return new Promise((resolve, reject) => {
    const stdout = child.stdout;
    if (stdout === null) {
      reject(new Error('The child has no stdout pipe.'));
      return;
    }
    let output = '';
    const timer = setTimeout(() => {
      reject(new Error(`The child did not take the lock. ${stderr()}`));
    }, 10_000);
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      reject(
        new Error(
          `The child stopped first. code=${String(code)} signal=${String(signal)} ${stderr()}`,
        ),
      );
    };
    child.once('exit', onExit);
    stdout.setEncoding('utf8');
    stdout.on('data', (chunk: string) => {
      output += chunk;
      if (output.includes('locked')) {
        clearTimeout(timer);
        child.off('exit', onExit);
        resolve();
      }
    });
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('takeBuildLock', () => {
  it('holds the lock, keeps the file and is safe to release two times', () => {
    const dir = tempDir();
    const lockFile = path.join(dir, '.build.lock');
    const lock = takeBuildLock(dir);
    expect(fs.existsSync(lockFile)).toBe(true);
    expect(() => takeBuildLock(dir)).toThrow(/build is running/i);
    expect(() => takeBuildLock(dir)).toThrow(/try again later/i);

    lock.release();
    lock.release();
    expect(fs.existsSync(lockFile)).toBe(true);

    const next = takeBuildLock(dir);
    next.release();
    expect(fs.existsSync(lockFile)).toBe(true);
  });

  it('refuses a second build while a child holds the lock and works after SIGKILL', async () => {
    const dir = tempDir();
    const lockModule = pathToFileURL(
      path.join(ROOT, 'src/catalog/build_lock.ts'),
    ).href;
    const script = [
      `import {takeBuildLock} from ${JSON.stringify(lockModule)};`,
      "const lock = takeBuildLock(process.env['CRUMB_LOCK_DIR']);",
      'globalThis.heldLock = lock;',
      "process.stdout.write('locked\\n');",
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        cwd: ROOT,
        env: {...process.env, CRUMB_LOCK_DIR: dir},
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });

    try {
      await waitForLock(child, () => stderr);
      expect(() =>
        buildCatalog({
          sources: [demoSource()],
          dir,
          now: new Date('2026-01-02T00:00:00.000Z'),
        }),
      ).toThrow(/build is running/i);
      expect(fs.existsSync(path.join(dir, '.build.lock'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'current.json'))).toBe(false);
      expect(
        fs.readdirSync(dir).filter(name => name.startsWith('catalog-')),
      ).toEqual([]);

      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
    }

    const report = buildCatalog({
      sources: [demoSource()],
      dir,
      now: new Date('2026-01-02T00:00:00.000Z'),
    });
    expect(fs.existsSync(report.path)).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')),
    ).toEqual({file: report.file});
  });
});
