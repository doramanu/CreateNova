import { randomInt } from 'node:crypto';

const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'; // nothing that looks like something else when read aloud

/** A code a person can read out or type: four groups of four, about 79 bits, so it can't be guessed. */
export function readableCode() {
  const group = () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  return [group(), group(), group(), group()].join('-');
}
