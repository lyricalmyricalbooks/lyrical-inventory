// The owner's black sign-in poster is never restyled. A style sweep once turned the handwritten tape into plain type.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = path => readFileSync(path, 'utf8');

it('keeps the handwritten lettering on the sign-in poster\'s tape', () => {
  const tape = read('src/styles/signin.css').match(/#pw-gate \.pw-marker \{[^}]*\}/)?.[0];
  expect(tape).toContain("font-family: 'Permanent Marker'");
  expect(tape).toContain('rotate(-3deg)');
  expect(read('index.html')).toContain('family=Permanent+Marker');
});
