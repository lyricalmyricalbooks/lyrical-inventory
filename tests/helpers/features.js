// Every feature file's source as one text, for the few checks that something is in none of them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/features');

export const readFeatures = () => fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()
  .map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');

/** One screen's source: its own file and the ones named after it (opencall.js, opencall-list.js, …), as one text. */
export const readScreen = (name) => fs.readdirSync(dir).filter((f) => f === `${name}.js` || (f.startsWith(`${name}-`) && f.endsWith('.js'))).sort()
  .map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
