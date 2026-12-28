/** @fileoverview Public IDs. */
import {randomInt} from 'node:crypto';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const ID_LENGTH = 10;

/**
 * Kinds of ID that Crumb makes. `line` is an ingredient line, and `group` is
 * one logged item with all its entries.
 */
export type IdKind =
  | 'entry'
  | 'water'
  | 'image'
  | 'own'
  | 'recipe'
  | 'meal'
  | 'line'
  | 'group'
  | 'token';

/** Makes a new random ID, for example `entry:4k2m9x7q1b`. */
export function newId(kind: IdKind): string {
  let id = '';
  for (let i = 0; i < ID_LENGTH; i++) {
    id += ALPHABET[randomInt(ALPHABET.length)];
  }
  return `${kind}:${id}`;
}
