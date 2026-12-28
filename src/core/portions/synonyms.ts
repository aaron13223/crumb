/** @fileoverview Synonyms and brands loaded from `data/synonyms.yaml`. */
import fs from 'node:fs';
import path from 'node:path';
import {parse} from 'yaml';
import {z} from 'zod';
import type {Synonyms} from '../contracts/food_lookup.ts';
import {normalizeText, singular, wordsOf} from '../text/normalize.ts';

const SYNONYMS_FILE = path.resolve(
  import.meta.dirname,
  '../../../data/synonyms.yaml',
);
const IGNORED_WORDS = new Set(['of', 'a', 'the', 'some']);

const synonymsFileSchema = z.object({
  canonical: z.record(z.string().min(1), z.array(z.string().min(1))),
  brands: z.array(z.string().min(1)),
});

type SynonymsFile = z.infer<typeof synonymsFileSchema>;

interface PhraseEntry {
  readonly key: readonly string[];
  readonly cluster: readonly string[];
}

interface BrandEntry {
  readonly words: readonly string[];
  readonly name: string;
}

function normalizedWords(text: string): string[] {
  return wordsOf(normalizeText(text));
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function phraseKey(words: readonly string[]): string {
  return words.map(singular).join(' ');
}

function buildPhrases(
  canonical: Readonly<Record<string, readonly string[]>>,
): PhraseEntry[] {
  const byKey = new Map<string, PhraseEntry>();
  for (const [word, aliases] of Object.entries(canonical)) {
    const cluster = unique(
      [word, ...aliases]
        .map(alias => normalizedWords(alias).join(' '))
        .filter(alias => alias !== ''),
    );
    for (const variant of cluster) {
      const key = phraseKey(normalizedWords(variant));
      if (!byKey.has(key)) {
        byKey.set(key, {key: key.split(' '), cluster});
      }
    }
  }
  return [...byKey.values()].sort(
    (a, b) =>
      b.key.length - a.key.length ||
      b.key.join(' ').length - a.key.join(' ').length,
  );
}

function buildBrands(brands: readonly string[]): BrandEntry[] {
  return unique(
    brands.map(brand => normalizedWords(brand).join(' ')).filter(Boolean),
  )
    .map(name => ({words: name.split(' '), name}))
    .sort(
      (a, b) =>
        b.words.length - a.words.length || b.name.length - a.name.length,
    );
}

/** Synonyms and brands read from YAML. */
export class YamlSynonyms implements Synonyms {
  private readonly phrases: readonly PhraseEntry[];
  private readonly brandEntries: readonly BrandEntry[];

  constructor(
    canonical: Readonly<Record<string, readonly string[]>>,
    brands: readonly string[],
  ) {
    this.phrases = buildPhrases(canonical);
    this.brandEntries = buildBrands(brands);
  }

  /** Loads and checks `data/synonyms.yaml`, or the given file. */
  static load(file?: string): YamlSynonyms {
    const raw: unknown = parse(fs.readFileSync(file ?? SYNONYMS_FILE, 'utf8'));
    const data = synonymsFileSchema.parse(raw);
    return new YamlSynonyms(data.canonical, data.brands);
  }

  groups(text: string): string[][] {
    const said = normalizedWords(text);
    if (said.length === 0) return [];
    const withoutIgnored = said.filter(word => !IGNORED_WORDS.has(word));
    const scan = withoutIgnored.length > 0 ? withoutIgnored : said;
    const result: string[][] = [];
    let index = 0;
    while (index < scan.length) {
      const match = this.matchPhrase(scan, index);
      if (match === undefined) {
        const word = scan[index];
        if (word === undefined) break;
        result.push([word]);
        index++;
        continue;
      }
      const spoken = scan.slice(index, index + match.key.length).join(' ');
      result.push(unique([spoken, ...match.cluster]));
      index += match.key.length;
    }
    return result;
  }

  brand(text: string): string | null {
    const words = normalizedWords(text);
    for (const entry of this.brandEntries) {
      for (let i = 0; i + entry.words.length <= words.length; i++) {
        if (entry.words.every((word, offset) => words[i + offset] === word)) {
          return entry.name;
        }
      }
    }
    return null;
  }

  private matchPhrase(
    words: readonly string[],
    start: number,
  ): PhraseEntry | undefined {
    for (const entry of this.phrases) {
      if (entry.key.length > words.length - start) continue;
      const matches = entry.key.every((word, offset) => {
        const spoken = words[start + offset];
        return spoken !== undefined && singular(spoken) === word;
      });
      if (matches) return entry;
    }
    return undefined;
  }
}
