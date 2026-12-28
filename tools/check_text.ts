/**
 * @fileoverview Examines the text of the project for the ASD-STE100 rules that
 * a script can find: sentence length, contractions and words that are not
 * approved. It reads Markdown files, comments, and the text in the code.
 */
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';

/** The STE limit for a sentence that gives a description. */
const MAX_WORDS = 25;
/** A code string with fewer words is a name or a value, not a sentence. */
const MIN_STRING_WORDS = 4;

/** Words that STE does not approve, with the approved alternative. */
const NOT_APPROVED: ReadonlyMap<string, string> = new Map([
  ['should', 'must, or can'],
  ['may', 'can'],
  ['might', 'can'],
  ['shall', 'must'],
  ['ensure', 'make sure'],
  ['ensures', 'makes sure'],
  ['verify', 'make sure'],
  ['verifies', 'makes sure'],
  ['utilize', 'use'],
  ['via', 'through, or with'],
  ['etc', 'write the full list'],
  ['e.g', 'for example'],
  ['i.e', 'that is'],
  ['however', 'but'],
  ['therefore', 'thus'],
  ['whilst', 'while'],
  ['upon', 'on, or when'],
  ['perform', 'do'],
  ['performs', 'does'],
  ['wrong', 'incorrect'],
  ['allow', 'let, or permit'],
  ['allows', 'lets, or permits'],
  ['need', 'must have, or is necessary'],
  ['needs', 'must have, or is necessary'],
  ['needed', 'necessary'],
  ['want', 'write the condition'],
  ['wants', 'write the condition'],
  ['wanted', 'write the condition'],
  ['simply', 'remove it'],
  ['just', 'only, or remove it'],
  ['easily', 'remove it'],
  ['please', 'remove it'],
]);

const CONTRACTION =
  /\b(?:\w+n['’]t|(?:it|that|there|what|let|he|she)['’]s|\w+['’](?:re|ve|ll|d))\b/i;

/** One text and the line where it starts. */
export interface TextPart {
  readonly line: number;
  readonly text: string;
}

/** One problem in one text. */
export interface TextProblem {
  readonly line: number;
  readonly message: string;
}

function withoutCode(text: string): string {
  return text
    .replace(/`[^`]*`/g, 'CODE')
    .replace(/\{@\w+[^}]*\}/g, 'CODE')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'URL')
    .replace(/"[^"]*"/g, 'QUOTE');
}

function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?:;])\s+|\n{2,}/)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence !== '');
}

/** The problems in one text. Inline code and quoted text are not examined. */
export function checkText(part: TextPart): TextProblem[] {
  const problems: TextProblem[] = [];
  const add = (message: string): void => {
    problems.push({line: part.line, message});
  };
  const plainText = withoutCode(part.text);
  if (/\w;(?:\s|$)/.test(plainText)) {
    add('semicolon: write two sentences');
  }
  for (const sentence of sentencesOf(plainText)) {
    const words = sentence.split(/\s+/).filter(word => /\w/.test(word));
    if (words.length > MAX_WORDS) {
      const start = words.slice(0, 6).join(' ');
      add(`${words.length} words in a sentence, "${start} ..."`);
    }
    const contraction = CONTRACTION.exec(sentence);
    if (contraction !== null) add(`contraction "${contraction[0]}"`);
    for (const word of words) {
      const plain = word.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
      const instead = NOT_APPROVED.get(plain);
      if (instead !== undefined) add(`"${plain}": use ${instead}`);
    }
  }
  return problems;
}

/** The paragraphs, list items and table cells of a Markdown text. */
export function markdownParts(source: string): TextPart[] {
  const parts: TextPart[] = [];
  let current: {line: number; text: string} | null = null;
  let fenced = false;
  const close = (): void => {
    if (current !== null) parts.push(current);
    current = null;
  };
  source.split('\n').forEach((raw, index) => {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) {
      close();
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    if (line === '' || /^\|?[\s|:-]+$/.test(line)) return close();
    if (line.startsWith('|')) {
      close();
      for (const cell of line.split('|')) {
        if (cell.trim() !== '') parts.push({line: index + 1, text: cell});
      }
      return;
    }
    const starts = /^(#{1,6}|[-*+]|\d+\.)\s+/.exec(line);
    if (starts !== null) close();
    const text = starts === null ? line : line.slice(starts[0].length);
    if (current === null) current = {line: index + 1, text};
    else current = {line: current.line, text: `${current.text} ${text}`};
    if (line.startsWith('#')) close();
  });
  close();
  return parts;
}

function cleanBlock(comment: string): string {
  return comment
    .replace(/^\/\*+|\*+\/$/g, '')
    .split('\n')
    .map(line => line.replace(/^\s*\*? ?/, ''))
    .map(line =>
      /^\s*(?:[-*]|\d+\.|@\w+)\s/.test(line) ? `\n\n${line}` : line,
    )
    .join('\n')
    .replace(/@fileoverview/g, '');
}

/**
 * The comments and the text strings of a TypeScript source. Strings that a `+`
 * joins are one text, and each `${...}` is one word.
 */
export function codeParts(source: string): TextPart[] {
  const token =
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/(?![/*\s])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*(?=[\s.,;)\]])/g;
  const parts: TextPart[] = [];
  let last: {kind: string; line: number; text: string; end: number} | null =
    null;
  const close = (): void => {
    if (last === null) return;
    const {kind, line, text} = last;
    const words = text.split(/\s+/).filter(word => /[a-z]/i.test(word));
    const isSql =
      /^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|WITH|PRAGMA|ALTER|ORDER|FROM)\b/;
    if (
      kind !== 'string' ||
      (words.length >= MIN_STRING_WORDS && !isSql.test(text))
    ) {
      parts.push({line, text});
    }
    last = null;
  };
  let line = 1;
  let seen = 0;
  for (const match of source.matchAll(token)) {
    const raw = match[0];
    line += source.slice(seen, match.index).split('\n').length - 1;
    seen = match.index;
    const between = last === null ? '' : source.slice(last.end, match.index);
    let kind = 'string';
    let text = raw.slice(1, -1).replace(/\$\{[^}]*\}/g, 'VALUE');
    if (raw.startsWith('/*')) {
      kind = 'block';
      text = cleanBlock(raw);
    } else if (raw.startsWith('//')) {
      kind = 'line';
      text = raw.slice(2).trim();
    } else if (raw.startsWith('/')) {
      close();
      continue;
    }
    if (/oxlint-disable|@ts-/.test(text)) {
      close();
      continue;
    }
    const joins =
      last !== null &&
      last.kind === kind &&
      ((kind === 'string' && /^\s*\+\s*$/.test(between)) ||
        (kind === 'line' && /^\n[ \t]*$/.test(between)));
    if (joins && last !== null) {
      last.text += kind === 'line' ? ` ${text}` : text;
      last.end = match.index + raw.length;
    } else {
      close();
      last = {kind, line, text, end: match.index + raw.length};
    }
  }
  close();
  return parts;
}

/** The comment blocks of a YAML, shell, SQL or Docker file. */
export function hashCommentParts(source: string): TextPart[] {
  const parts: TextPart[] = [];
  let current: {line: number; text: string} | null = null;
  source.split('\n').forEach((raw, index) => {
    const comment = /^\s*(?:#(?!!)|--)\s?(.*)$/.exec(raw);
    const text = comment?.[1]?.trim() ?? '';
    if (text === '') {
      if (current !== null) parts.push(current);
      current = null;
    } else if (current === null) current = {line: index + 1, text};
    else current = {line: current.line, text: `${current.text} ${text}`};
  });
  if (current !== null) parts.push(current);
  return parts;
}

function withoutStrings(source: string): string {
  return source.replace(
    /`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g,
    "''",
  );
}

function partsOf(file: string, source: string): TextPart[] {
  if (file.endsWith('.md')) return markdownParts(source);
  if (/\.(ts|cjs|js|mjs)$/.test(file)) {
    // Test data can have any text; only the comments of a test are examined.
    const isTest = file.endsWith('.test.ts') || file.startsWith('tests/');
    return codeParts(isTest ? withoutStrings(source) : source);
  }
  return hashCommentParts(source);
}

function main(): void {
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard'],
    {encoding: 'utf8'},
  )
    .split('\n')
    .filter(file =>
      /(\.(md|ts|cjs|ya?ml|sh|sql|service|timer)|Dockerfile)$/.test(file),
    )
    .filter(file => !file.startsWith('tests/lint/fixtures/'))
    .filter(file => file !== 'tools/check_text.ts' && fs.existsSync(file));
  let count = 0;
  for (const file of files) {
    for (const part of partsOf(file, fs.readFileSync(file, 'utf8'))) {
      for (const problem of checkText(part)) {
        console.error(`${file}:${problem.line}: ${problem.message}`);
        count++;
      }
    }
  }
  if (count > 0) {
    console.error(`${count} text problems. See docs/writing.md.`);
    process.exitCode = 1;
  }
}

if (import.meta.main) main();
