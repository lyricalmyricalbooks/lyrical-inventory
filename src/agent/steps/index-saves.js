// What the small steps are checked against, and doing the one that was pressed. Each area is read only when it is asked for.
import { appSaves } from './app-saves.js';
import { booknetSaves } from './booknet-saves.js';
import { moneySaves } from './money-saves.js';
import { openCallSaves } from './open-call-saves.js';
import { readersSaves } from './readers-saves.js';
import { shippingSaves } from './shipping-saves.js';
import { tidySaves } from './tidy-saves.js';

const AREAS = { openCall: openCallSaves, readers: readersSaves, shipping: shippingSaves, money: moneySaves, tidy: tidySaves, booknet: booknetSaves, app: appSaves };

/** `{ area: its facts, or null while its screen is still opening }`, each read once. */
export function stepFacts() {
  const kept = {};
  return Object.defineProperties({}, Object.fromEntries(Object.entries(AREAS).map(([name, a]) => [name, { enumerable: true, get: () => (Object.hasOwn(kept, name) ? kept[name] : (kept[name] = a.facts())) }])));
}
/** Open the screen a step needs, once it is asked for. */
export const readySteps = (name) => AREAS[name]?.ready?.();
export const STEP_DOES = Object.assign({}, ...Object.values(AREAS).map((a) => a.does));
