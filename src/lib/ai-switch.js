// The owner's off switch for this app's AI (assistant › Settings). The server enforces it for everything that goes
// through it; this copy also stops the requests this browser sends with the owner's own Gemini or OpenRouter key.
// The truth is settings/cloudConfig.aiOff: it is read when the app opens and each time the server answers about the AI.
import { getLocalStorage, storageRead, storageRemove, storageSet } from '../data/device.js';
const KEY = 'lm-ai-off';
export const AI_OFF = 'The AI is switched off. Switch it on in the assistant\'s Settings';
let memory = false;

export function aiOff() {
  return getLocalStorage() ? storageRead(KEY) === '1' : memory;
}
export function noteAiOff(off) {
  memory = off === true;
  if (memory) storageSet(KEY, '1'); else storageRemove(KEY); // site data blocked: kept for this visit
}
export const aiOffError = () => Object.assign(new Error(AI_OFF), { status: 409, aiOff: true, __alreadyFriendly: true, systemic: `${AI_OFF}.` });
/** At the door of every AI request. */
export function assertAiOn() {
  if (aiOff()) throw aiOffError();
}
