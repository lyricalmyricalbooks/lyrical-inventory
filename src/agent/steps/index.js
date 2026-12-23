// Every small step the helper can put behind a button, by area. Pure; index-saves.js does them.
import { app } from './app.js';
import { booknet } from './booknet.js';
import { moneySteps } from './money.js';
import { openCall } from './open-call.js';
import { readers } from './readers.js';
import { shipping } from './shipping.js';
import { tidy } from './tidy.js';

export const AREAS = [openCall, readers, shipping, moneySteps, tidy, booknet, app];
export const STEP_TOOLS = AREAS.map((a) => a.tool);
/** The tool a step belongs to, or undefined. */
export const areaOfTool = (name) => AREAS.find((a) => a.tool.name === name);
/** The area a step belongs to. No two areas share a step's name (tests/agent-steps.test.js). */
export const areaOfStep = (act) => AREAS.find((a) => Object.hasOwn(a.steps, act));
export const STEPS = AREAS.flatMap((a) => Object.keys(a.steps));
export const STEP_KINDS = Object.fromEntries(AREAS.flatMap((a) => Object.entries(a.kinds).map(([kind, k]) => [kind, { ...k, area: a.name }])));
