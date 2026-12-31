// Every style sheet the app draws from, joined in reading order (src/styles/index.css, then the sheets a screen loads
// when it opens). A test that asks "does this rule exist" reads this, never one file by name, so rules can move.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
const text = (file) => readFileSync(join(SRC, file), 'utf8').replace(/\r\n/g, '\n');

/** Paths under src/, in the order the browser reads them. */
export function styleFiles() {
  const main = [...text('styles/index.css').matchAll(/@import '\.\/([^']+)'/g)].map((m) => `styles/${m[1]}`);
  const rest = readdirSync(SRC, { recursive: true }).map((f) => String(f).replaceAll('\\', '/'))
    .filter((f) => f.endsWith('.css') && f !== 'styles/index.css' && !main.includes(f)).sort();
  return [...main, ...rest];
}

export const readStyles = () => styleFiles().map(text).join('\n');
