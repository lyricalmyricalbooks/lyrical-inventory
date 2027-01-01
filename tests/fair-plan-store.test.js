import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { fairPlans, loadFairPlans, resetFairPlans, saveFairPlan, sendFairPlans } from '../src/lib/fair-plan-store.js';
import { newPlan, plansFromDoc, plansToDoc } from '../src/lib/fair-plan.js';
import { cloud as door } from '../src/data/cloud.js';

let cloud;
const plan = (over) => newPlan({ id: 'f1', name: 'Zine Fair', start: '2027-01-15', ...over });

beforeEach(() => {
  localStorage.clear();
  resetFairPlans();
  cloud = null;
  door.auth = { currentUser: { uid: 'me' } };
  window.IS_PUBLISHER = true;
  door.loadSettings = vi.fn(async () => cloud);
  door.saveSettings = vi.fn(async (_key, doc) => { cloud = structuredClone(doc); return true; });
});
afterEach(() => {
  resetFairPlans();
  for (const k of ['auth', 'loadSettings', 'saveSettings']) delete door[k];
  delete window.IS_PUBLISHER;
});

describe('fair plans on more than one device', () => {
  it('keeps a plan on this device at once, with no signal', () => {
    door.loadSettings = vi.fn(async () => { throw new Error('offline'); });
    saveFairPlan(plan());
    resetFairPlans();
    expect(fairPlans().map((p) => p.name)).toEqual(['Zine Fair']);
  });

  it('reads the shared copy before it sends anything, so an old phone never wipes it', async () => {
    cloud = plansToDoc([plan({ id: 'desk', name: 'From the desk' })]);
    saveFairPlan(plan());
    await sendFairPlans();
    expect(door.loadSettings).toHaveBeenCalled();
    expect(plansFromDoc(cloud).map((p) => p.id).sort()).toEqual(['desk', 'f1']);
    expect(fairPlans()).toHaveLength(2);
  });

  it('sends nothing when the shared copy cannot be read', async () => {
    door.loadSettings = vi.fn(async () => { throw new Error('offline'); });
    saveFairPlan(plan());
    await sendFairPlans();
    expect(door.saveSettings).not.toHaveBeenCalled();
    expect(fairPlans()).toHaveLength(1);
  });

  it('never touches the shared record for an author', async () => {
    window.IS_PUBLISHER = false;
    saveFairPlan(plan());
    await sendFairPlans();
    await loadFairPlans({ force: true });
    expect(door.loadSettings).not.toHaveBeenCalled();
    expect(door.saveSettings).not.toHaveBeenCalled();
  });

  it('keeps two people on one device apart', () => {
    saveFairPlan(plan());
    door.auth = { currentUser: { uid: 'someone-else' } };
    expect(fairPlans()).toEqual([]);
  });
});
