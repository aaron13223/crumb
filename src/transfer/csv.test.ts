import {describe, expect, it} from 'vitest';
import {readCsv, writeCsv} from './csv.ts';

describe('readCsv', () => {
  it('reads a BOM, CRLF, quoted commas, escaped quotes and embedded newlines', () => {
    const text =
      '\uFEFF"name","note"\r\n' +
      '"Broccoli, raw","he said ""hi"""\r\n' +
      '"Toast","line one\nline two"\r\n' +
      '"Tea","one\r\ntwo"\r\n';
    expect(readCsv(text)).toEqual([
      ['name', 'note'],
      ['Broccoli, raw', 'he said "hi"'],
      ['Toast', 'line one\nline two'],
      ['Tea', 'one\r\ntwo'],
    ]);
  });

  it('skips blank lines and reads a final row without a newline', () => {
    expect(readCsv('a,b\r\n\r\n1,2\r\n\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(readCsv('a,b\n1,"two"')).toEqual([
      ['a', 'b'],
      ['1', 'two'],
    ]);
  });

  it('accepts CR-only record separators and a BOM with no data', () => {
    expect(readCsv('a,b\r1,2\r')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(readCsv('')).toEqual([]);
    expect(readCsv('\uFEFF')).toEqual([]);
  });

  it('keeps an empty quoted field and an unquoted stray quote', () => {
    expect(readCsv('a,b\n"",x"y')).toEqual([
      ['a', 'b'],
      ['', 'x"y'],
    ]);
  });

  it('rejects an unclosed quoted field', () => {
    expect(() => readCsv('a,b\n"x,y\n')).toThrow(/Unclosed quoted field/);
  });
});

describe('writeCsv', () => {
  it('quotes commas, quotes and line breaks, and writes blanks for null', () => {
    expect(
      writeCsv([
        ['plain', 'a,b', 'c"d', 'line one\nline two', 'cr\rhere'],
        ['one', null, undefined, 2, true],
      ]),
    ).toBe(
      'plain,"a,b","c""d","line one\nline two","cr\rhere"\n' + 'one,,,2,true\n',
    );
  });

  it('round-trips mixed rows through readCsv', () => {
    const rows = [
      ['name', 'note', 'number', 'flag'],
      ['Broccoli, raw', 'he said "hi"', 2, true],
      ['Toast', 'line one\nline two', null, ''],
    ];
    expect(readCsv(writeCsv(rows))).toEqual([
      ['name', 'note', 'number', 'flag'],
      ['Broccoli, raw', 'he said "hi"', '2', 'true'],
      ['Toast', 'line one\nline two', '', ''],
    ]);
  });

  it('returns empty text for no rows', () => {
    expect(writeCsv([])).toBe('');
  });
});
