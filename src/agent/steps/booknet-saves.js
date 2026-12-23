// The BookNet steps (booknet.js), through the same functions as the buttons on the BookNet page.
import { keyOf } from './frame.js';

let page = null;
/** The page's own copy of the details, read fresh. Without it (offline) the step says so instead of guessing. */
async function ready() {
  try {
    page = await import('../../features/booknet.js');
    await page.openBookNetDetails();
  } catch (e) {
    console.warn('Assistant: the BookNet details could not be read', e);
  }
}
function facts() {
  const now = page?.bookNetNow() || null;
  if (!now) ready();
  return now;
}
const done = (said = '') => ({ ok: true, said });
const NO = { ok: false, unsure: false, problem: 'It could not be saved. Nothing was changed. Check your connection and try again.' };

const does = {
  async booknet_file() {
    const { name, noted } = await page.download();
    if (!name) return { ...NO, problem: 'No file was made. Check your connection and try again.' };
    return done(noted ? `Saved as ${name}. Next, drag it into BookNet’s onix folder in FileZilla.` : `Saved as ${name}, but its number could not be noted. Open the BookNet page before you make another.`);
  },
  booknet_details: async (p) => ((await page.saveDetails(keyOf(p.id), p.set)) ? done() : NO),
  async booknet_settle(p) {
    const id = keyOf(p.id);
    const out = p.use === 'toApp' ? await page.addIsbnToApp(id) : await page.settleDifference(id, p.field, p.use);
    return out ? done() : NO;
  },
};

export const booknetSaves = { ready, facts, does };
