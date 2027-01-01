// The way in to the Tax Centre before its file has arrived (src/features/taxcentre-door.js).
import { describe, it, expect, vi } from 'vitest';

const drawn = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/toast.js', () => ({ showToast: vi.fn() }));
vi.mock('../src/features/taxcentre.js', () => ({ renderTaxCenter: drawn }));

describe('the Tax Centre before it has loaded', () => {
  it('is drawn once for every change that asked before it was here, then straight away', async () => {
    const { renderTaxCenter, openTaxCentre } = await import('../src/features/taxcentre-door.js');
    renderTaxCenter();
    renderTaxCenter();
    expect(drawn).not.toHaveBeenCalled();
    await openTaxCentre();
    await new Promise(r => setTimeout(r, 5));
    expect(drawn).toHaveBeenCalledTimes(1);
    renderTaxCenter();
    expect(drawn).toHaveBeenCalledTimes(2);
  });
});
