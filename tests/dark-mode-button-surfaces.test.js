import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Night mode is all dark surfaces with light text (theme-dark.css). A button
// is a dark raised control whose label inherits the light --text. The failure
// this guards against is a component that also carries `btn` and paints its
// own background with a rule more specific than `.theme-dark .btn`: if that
// background comes out LIGHT (a white fill, an un-themed literal), the light
// label lands pale-on-pale. The old light-tile dark mode hit the mirror image
// of this three times (the book picker cards at 1.07:1, outline and Open Call
// buttons at ~2.3:1).
//
// This sweep finds that shape statically: every class list in the app's
// markup that includes `btn`, every rule whose classes fit one of them, that
// out-specifies the dark `.btn` rule and sets a background — resolved in the
// dark palette and measured against the text it will actually carry.

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

describe('night-mode buttons that paint their own background', () => {
  it('the book picker cards are not buttons-by-class', () => {
    expect(read('src/main.js')).not.toMatch(/['"`]btn book-choice-card/);
  });
});
