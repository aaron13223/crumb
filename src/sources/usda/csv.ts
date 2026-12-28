/** @fileoverview A small streaming reader for quoted CSV files. */
import fs from 'node:fs';
import {StringDecoder} from 'node:string_decoder';

const CHUNK_SIZE = 64 * 1024;
const BOM = '\uFEFF';

/** A CSV file's header and a fresh iterable of its data rows. */
export interface CsvTable {
  readonly header: readonly string[];
  rows(): Generator<readonly string[]>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function finishRow(
  row: readonly string[],
  field: string,
  rowStarted: boolean,
): readonly string[] | null {
  const complete = [...row, field];
  if (!rowStarted && complete.length === 1 && complete[0] === '') return null;
  return complete;
}

function* rawRecords(filePath: string): Generator<readonly string[]> {
  let fd: number;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch (error) {
    throw new Error(
      `Cannot open CSV file ${filePath}: ${errorMessage(error)}`,
      {cause: error},
    );
  }
  const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
  const decoder = new StringDecoder('utf8');
  try {
    let field = '';
    let row: string[] = [];
    let inQuotes = false;
    let pendingQuote = false;
    let skipLineFeed = false;
    let rowStarted = false;
    let fieldStarted = false;
    let firstChunk = true;

    for (;;) {
      const bytesRead = fs.readSync(fd, buffer, 0, CHUNK_SIZE, null);
      const atEnd = bytesRead === 0;
      let chunk = atEnd
        ? decoder.end()
        : decoder.write(buffer.subarray(0, bytesRead));

      if (firstChunk && chunk.length > 0) {
        firstChunk = false;
        if (chunk.startsWith(BOM)) chunk = chunk.slice(1);
      }
      if (atEnd && chunk.length === 0) break;

      let i = 0;
      while (i < chunk.length) {
        if (skipLineFeed) {
          skipLineFeed = false;
          if (chunk.charAt(i) === '\n') {
            i++;
            continue;
          }
        }
        if (pendingQuote) {
          pendingQuote = false;
          if (chunk.charAt(i) === '"') {
            field += '"';
            i++;
            continue;
          }
          inQuotes = false;
        }
        if (inQuotes) {
          const close = chunk.indexOf('"', i);
          if (close === -1) {
            const text = chunk.slice(i);
            if (text !== '') {
              field += text;
              rowStarted = true;
              fieldStarted = true;
            }
            i = chunk.length;
            break;
          }
          if (close > i) {
            field += chunk.slice(i, close);
            rowStarted = true;
            fieldStarted = true;
          }
          if (close + 1 < chunk.length) {
            if (chunk.charAt(close + 1) === '"') {
              field += '"';
              i = close + 2;
              continue;
            }
            inQuotes = false;
            i = close + 1;
            continue;
          }
          pendingQuote = true;
          i = close + 1;
          continue;
        }

        const start = i;
        while (i < chunk.length) {
          const ch = chunk.charAt(i);
          if (ch === ',' || ch === '\n' || ch === '\r' || ch === '"') break;
          i++;
        }
        if (i > start) {
          field += chunk.slice(start, i);
          rowStarted = true;
          fieldStarted = true;
        }
        if (i >= chunk.length) break;

        const special = chunk.charAt(i);
        if (special === ',') {
          row.push(field);
          field = '';
          fieldStarted = false;
          rowStarted = true;
          i++;
        } else if (special === '\n') {
          const complete = finishRow(row, field, rowStarted);
          row = [];
          field = '';
          fieldStarted = false;
          rowStarted = false;
          i++;
          if (complete !== null) yield complete;
        } else if (special === '\r') {
          const complete = finishRow(row, field, rowStarted);
          row = [];
          field = '';
          fieldStarted = false;
          rowStarted = false;
          skipLineFeed = true;
          i++;
          if (complete !== null) yield complete;
        } else if (!fieldStarted && field === '') {
          inQuotes = true;
          rowStarted = true;
          fieldStarted = true;
          i++;
        } else {
          field += '"';
          rowStarted = true;
          fieldStarted = true;
          i++;
        }
      }
      if (atEnd) break;
    }

    if (pendingQuote) {
      pendingQuote = false;
      inQuotes = false;
    }
    if (inQuotes) {
      throw new Error(`Unclosed quoted field in CSV file ${filePath}.`);
    }
    const complete = finishRow(row, field, rowStarted);
    if (complete !== null) yield complete;
  } finally {
    fs.closeSync(fd);
  }
}

function* dataRows(filePath: string): Generator<readonly string[]> {
  let first = true;
  for (const row of rawRecords(filePath)) {
    if (first) {
      first = false;
      continue;
    }
    yield row;
  }
}

/**
 * Reads the header of a CSV file and returns a factory for its data rows.
 * `rows()` can be called more than once. Each call opens the file again.
 */
export function readCsv(filePath: string): CsvTable {
  const iterator = rawRecords(filePath);
  const first = iterator.next();
  iterator.return(undefined);
  if (first.done) {
    throw new Error(`CSV file is empty: ${filePath}`);
  }
  return {header: first.value, rows: () => dataRows(filePath)};
}
