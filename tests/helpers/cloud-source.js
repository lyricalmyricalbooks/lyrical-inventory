// The text of everything behind the cloud's door (src/data/firebase/), for the few rules that can only be checked by reading.
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '../../src/data/firebase');
export const cloudSource = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()
  .map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n')).join('\n');
