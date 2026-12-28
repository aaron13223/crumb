/** @fileoverview Tests of the text check. */
import {describe, expect, it} from 'vitest';
import {
  checkText,
  codeParts,
  hashCommentParts,
  markdownParts,
} from '../../tools/check_text.ts';

function messages(text: string): string[] {
  return checkText({line: 1, text}).map(problem => problem.message);
}

describe('checkText', () => {
  it('accepts a short sentence with approved words', () => {
    expect(messages('Run the check. Then read the message.')).toEqual([]);
  });

  it('finds long sentences, contractions, semicolons and words', () => {
    expect(messages('word '.repeat(26))[0]).toContain('26 words');
    expect(messages('word '.repeat(25))).toEqual([]);
    expect(messages("Crumb doesn't guess.")[0]).toContain('contraction');
    expect(messages('Stop the server; start it.')[0]).toContain('semicolon');
    expect(messages('You should stop.')[0]).toContain('must, or can');
  });

  it('ignores inline code and quoted text', () => {
    expect(messages('Do not write `should` or "may; might".')).toEqual([]);
  });
});

describe('text parts', () => {
  it('reads Markdown without code blocks, and each table cell alone', () => {
    const source = '# Title\n\nOne\ntwo.\n\n```sh\nmay\n```\n\n| a | b |\n';
    expect(markdownParts(source).map(part => part.text.trim())).toEqual([
      'Title',
      'One two.',
      'a',
      'b',
    ]);
  });

  it('joins comment lines and strings, and ignores SQL and short strings', () => {
    const source = [
      '// First line',
      '// and second line.',
      "const a = 'One text that is ' +",
      "  'in two parts';",
      "const b = 'short';",
      'const c = `SELECT a FROM b WHERE c`;',
    ].join('\n');
    expect(codeParts(source)).toEqual([
      {line: 1, text: 'First line and second line.'},
      {line: 3, text: 'One text that is in two parts'},
    ]);
  });

  it('reads the comments of YAML files', () => {
    expect(hashCommentParts('# One\n# two.\nkey: may\n')).toEqual([
      {line: 1, text: 'One two.'},
    ]);
  });
});
