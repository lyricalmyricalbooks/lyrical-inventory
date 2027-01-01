// A name's first letter on a pastel tile.
import { escapeHtml } from './html.js';

const TONES = ['mint', 'apricot', 'sky', 'lilac'];

/** A shop's or person's first letter on a pastel tile; the same name always gets the same colour. */
export function letterHtml(name) {
  const said = String(name || '').replace(/^[^\p{L}\p{N}]+/u, '');
  const n = [...said].reduce((sum, c) => sum + c.codePointAt(0), 0);
  return `<span class="bn-letter is-${TONES[n % TONES.length]}" aria-hidden="true">${escapeHtml(([...said][0] || '•').toUpperCase())}</span>`;
}
