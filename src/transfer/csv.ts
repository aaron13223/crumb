/** @fileoverview Reading and writing CSV text with quotes and line breaks. */

const BOM = '\uFEFF';

/** One value written to a CSV cell. `null` and `undefined` become blank. */
export type CsvValue = string | number | boolean | null | undefined;

function isRecordEnd(text: string, index: number): boolean {
  const char = text.charAt(index);
  return char === '\r' || char === '\n';
}

/**
 * Parses CSV text into rows of strings. It accepts a leading BOM, CRLF, LF or
 * CR record separators, quoted commas, doubled quotes and line breaks inside
 * quoted fields. Blank lines are skipped. An unclosed quote is an error.
 */
export function readCsv(text: string): string[][] {
  const input = text.startsWith(BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;
  let rowStarted = false;
  let index = 0;

  while (index < input.length) {
    const char = input.charAt(index);
    if (inQuotes) {
      if (char === '"') {
        if (input.charAt(index + 1) === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        index++;
        continue;
      }
      field += char;
      index++;
      continue;
    }

    if (char === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      rowStarted = true;
      index++;
      continue;
    }
    if (char === ',') {
      row.push(field);
      field = '';
      fieldStarted = false;
      rowStarted = true;
      index++;
      continue;
    }
    if (isRecordEnd(input, index)) {
      if (char === '\r' && input.charAt(index + 1) === '\n') index++;
      if (rowStarted || field !== '' || row.length > 0) {
        row.push(field);
        rows.push(row);
      }
      row = [];
      field = '';
      fieldStarted = false;
      rowStarted = false;
      index++;
      continue;
    }

    field += char;
    fieldStarted = true;
    rowStarted = true;
    index++;
  }

  if (inQuotes) {
    throw new Error('Unclosed quoted field in CSV.');
  }
  if (rowStarted || field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function cellText(value: CsvValue): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

function quoteCell(text: string): string {
  if (!/[",\r\n]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * Writes rows as CSV text. Cells with a comma, quote or line break are quoted.
 * Quotes are doubled. The result ends with a line break when it has rows.
 */
export function writeCsv(rows: readonly (readonly CsvValue[])[]): string {
  if (rows.length === 0) return '';
  const lines = rows.map(row =>
    row.map(value => quoteCell(cellText(value))).join(','),
  );
  return `${lines.join('\n')}\n`;
}
