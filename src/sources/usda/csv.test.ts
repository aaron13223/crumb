import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterAll, describe, expect, it} from 'vitest';
import {readCsv} from './csv.ts';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-usda-csv-'));

function tempFile(content: string, name = 'data.csv'): string {
  fs.mkdirSync(TEST_ROOT, {recursive: true});
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'case-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

afterAll(() => {
  fs.rmSync(TEST_ROOT, {recursive: true, force: true});
});

describe('readCsv', () => {
  it('reads a BOM, quoted commas, escaped quotes and embedded newlines', () => {
    const file = tempFile(
      '\uFEFF"name","note"\r\n' +
        '"Broccoli, raw","he said ""hi"""\r\n' +
        '"Toast","line one\nline two"\r\n',
    );
    const table = readCsv(file);
    expect(table.header).toEqual(['name', 'note']);
    expect([...table.rows()]).toEqual([
      ['Broccoli, raw', 'he said "hi"'],
      ['Toast', 'line one\nline two'],
    ]);
  });

  it('reads records again on a fresh iterator and skips blank lines', () => {
    const file = tempFile('a,b\r\n\r\n1,2\r\n\r\n');
    const table = readCsv(file);
    expect([...table.rows()]).toEqual([['1', '2']]);
    expect([...table.rows()]).toEqual([['1', '2']]);
  });

  it('keeps CRLF inside a quoted field and removes it between records', () => {
    const file = tempFile('a,b\r\n"x","one\r\ntwo"\r\n"y","z"\r\n');
    const table = readCsv(file);
    expect([...table.rows()]).toEqual([
      ['x', 'one\r\ntwo'],
      ['y', 'z'],
    ]);
  });

  it('reads a final quoted row without a trailing newline', () => {
    const file = tempFile('a,b\n1,"two"');
    expect([...readCsv(file).rows()]).toEqual([['1', 'two']]);
  });

  it('rejects an unclosed quoted field', () => {
    const file = tempFile('a,b\n"x,y\n');
    expect(() => [...readCsv(file).rows()]).toThrow(/Unclosed quoted field/);
  });

  it('rejects an empty CSV file', () => {
    const file = tempFile('');
    expect(() => readCsv(file)).toThrow(/empty/);
  });

  it('reports a missing file', () => {
    const file = path.join(TEST_ROOT, 'not-there.csv');
    expect(() => readCsv(file)).toThrow(/Cannot open CSV file/);
  });
});
