// The box and its weight: each book's saved parcel, changing units, and growing
// the parcel with the number of copies.
import { activeBook, BOOK_LIST, BOOKS } from '../core/store.js';
import { updateShippoCustomsTotalHint } from './customs.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { closeM, openM } from '../lib/modal.js';
import { saveCatalogWithDeletions } from '../core/catalogue.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';
import { writeJson } from '../data/device.js';

let shippoBaseSpecs = { length: 25, width: 20, height: 2.5, dim_unit: 'cm', weight: 0.5, weight_unit: 'kg' };
const setShippoBaseSpecs = (specs) => { shippoBaseSpecs = specs; };

const GENERIC_SHIP_SPECS = { length: 25, width: 20, height: 2.5, dim_unit: 'cm', weight: 0.5, weight_unit: 'kg' };

// Measured specs for the catalog's own titles, keyed by book id. Keyed by id
// rather than matched against the title, because a rename used to drop a book
// silently back onto GENERIC_SHIP_SPECS and mis-rate every quote for it with no
// visible sign. Anything saved on the book record itself still wins over this;
// this is only the fallback for books whose ship fields were never filled in.
const BOOK_SHIP_PRESETS = {
  altrove: { length: 25.4, width: 20.3, height: 2, dim_unit: 'cm', weight: 0.5, weight_unit: 'kg' },
  hound: { length: 30.5, width: 22.9, height: 3, dim_unit: 'cm', weight: 1, weight_unit: 'kg' },
  archaeology: { length: 22.9, width: 17.8, height: 1.5, dim_unit: 'cm', weight: 0.4, weight_unit: 'kg' },
  sistema: { length: 20.3, width: 15.2, height: 1.3, dim_unit: 'cm', weight: 0.3, weight_unit: 'kg' },
  nobody: { length: 25.4, width: 20.3, height: 2, dim_unit: 'cm', weight: 0.45, weight_unit: 'kg' },
  collective: { length: 25.4, width: 20.3, height: 2, dim_unit: 'cm', weight: 0.55, weight_unit: 'kg' },
};

// Legacy title matching, kept only as a tertiary hop so a book copied to a new
// id under a known title still rates correctly. Never the reason a rename works.
const LEGACY_TITLE_PRESET_IDS = ['altrove', 'hound', 'archaeology', 'sistema', 'nobody', 'collective'];

// Returns the specs plus where they came from, so callers can tell the user when
// a quote is running on generic numbers rather than this book's real dimensions.
function resolveBookPresetSpecs(book) {
  if (!book) return { specs: { ...GENERIC_SHIP_SPECS }, source: 'generic' };

  // Prioritize custom specifications saved on the book
  if (book.shipLength && book.shipWidth && book.shipHeight && book.shipWeight) {
    return {
      source: 'book',
      specs: {
        length: book.shipLength,
        width: book.shipWidth,
        height: book.shipHeight,
        dim_unit: book.shipDimUnit || 'cm',
        weight: book.shipWeight,
        weight_unit: book.shipWeightUnit || 'kg'
      },
    };
  }

  const byId = BOOK_SHIP_PRESETS[book.id];
  if (byId) return { specs: { ...byId }, source: 'preset' };

  const title = (book.title || '').toLowerCase();
  const legacyId = LEGACY_TITLE_PRESET_IDS.find(id => title.includes(id));
  if (legacyId) return { specs: { ...BOOK_SHIP_PRESETS[legacyId] }, source: 'preset' };

  return { specs: { ...GENERIC_SHIP_SPECS }, source: 'generic' };
}

function getBookPresetSpecs(book) {
  return resolveBookPresetSpecs(book).specs;
}

/**
 * Load a book's saved box into the parcel fields.
 *
 * `silent` is for the automated path: when an order fills the whole form in
 * one go, this fires alongside the address and the quantity, and three toasts
 * stacking on top of each other reads as noise rather than confirmation. The
 * caller then says the one thing worth saying. The return value tells it
 * whether the box came from real saved dimensions or the generic fallback, so
 * a guessed weight can still be called out in that single message.
 */
function onShippoBookPresetChange({ silent = false } = {}) {
  const select = $('ship-preset-book');
  if (!select || !select.value) return '';

  const book = BOOKS[select.value];
  if (!book) return '';

  const { specs, source } = resolveBookPresetSpecs(book);

  // Set quantity back to 1
  const qtyInput = $('sp-qty');
  if (qtyInput) qtyInput.value = '1';

  // Update inputs
  $('sp-length').value = specs.length;
  $('sp-width').value = specs.width;
  $('sp-height').value = specs.height;
  $('sp-dim-unit').value = specs.dim_unit;
  $('sp-weight').value = specs.weight;
  $('sp-weight-unit').value = specs.weight_unit;
  const customsValue = $('sp-customs-value');
  if (customsValue) {
    customsValue.value = (book.shipCustomsVal != null)
      ? parseFloat(book.shipCustomsVal).toFixed(2)
      : Math.max(1, parseFloat(book.listPrice || book.price || customsValue.value || 25)).toFixed(2);
  }
  const customsDescription = $('sp-customs-description');
  if (customsDescription) {
    customsDescription.value = book.shipCustomsDesc || `${book.title || 'Printed books'} - printed books`.slice(0, 80);
  }
  const customsHs = $('sp-customs-hs');
  if (customsHs) {
    customsHs.value = book.shipHsCode || '490199';
  }
  if (book.shipIncoterm && $('sp-incoterm')) {
    $('sp-incoterm').value = book.shipIncoterm;
  }

  // Update base specifications cache
  shippoBaseSpecs = {
    length: specs.length,
    width: specs.width,
    height: specs.height,
    dim_unit: specs.dim_unit,
    weight: specs.weight,
    weight_unit: specs.weight_unit
  };

  updateShippoCustomsTotalHint();
  screens.renderShippoRateReadiness();

  if (!silent) {
    if (source === 'generic') {
      showToast(`⚠ ${book.title} has no shipping specs — quoting on generic 25×20×2.5 cm / 0.5 kg. Set its dimensions in the book editor or click "Save to Book Preset".`, 'warn', 6000);
    } else {
      showToast(`✓ Package preset loaded: ${book.title}`);
    }
  }
  return source;
}

/**
 * Open modal to save the current parcel and customs specifications to a book preset in the catalog.
 */
function openSaveBookPresetModal() {
  const select = $('sbp-target-book');
  if (!select) return;

  const currentPresetVal = $('ship-preset-book')?.value || activeBook || (BOOK_LIST[0]?.id || '');
  draw(select, '<option value="">— Select a catalogue book to update —</option>' +
    BOOK_LIST.map(b => `<option value="${escapeHtml(b.id)}" ${b.id === currentPresetVal ? 'selected' : ''}>${escapeHtml(b.title)} (${escapeHtml(b.id)})</option>`).join(''));

  renderSaveBookPresetPreview();
  openM('save-book-preset');
}

/**
 * Render the live preview of dimensions, weight, and customs values to be saved to the book preset.
 */
function renderSaveBookPresetPreview() {
  const preview = $('sbp-specs-preview');
  if (!preview) return;

  const qty = Math.max(1, parseInt($('sp-qty')?.value || '1', 10));
  const length = parseFloat($('sp-length')?.value || '0');
  const width = parseFloat($('sp-width')?.value || '0');
  const totalHeight = parseFloat($('sp-height')?.value || '0');
  const dimUnit = $('sp-dim-unit')?.value || 'cm';
  const totalWeight = parseFloat($('sp-weight')?.value || '0');
  const weightUnit = $('sp-weight-unit')?.value || 'kg';
  const customsVal = parseFloat($('sp-customs-value')?.value || '0');
  const customsDesc = $('sp-customs-description')?.value?.trim() || '';
  const hsCode = $('sp-customs-hs')?.value?.trim() || '';
  const incoterm = $('sp-incoterm')?.value || 'auto';

  const singleHeight = totalHeight > 0 ? (totalHeight / qty) : 0;
  const singleWeight = totalWeight > 0 ? (totalWeight / qty) : 0;

  const formattedHeight = singleHeight ? (Math.round(singleHeight * 100) / 100) : '—';
  const formattedWeight = singleWeight ? (singleWeight >= 10 ? (Math.round(singleWeight * 100) / 100) : (Math.round(singleWeight * 10000) / 10000)) : '—';

  const scalingNote = qty > 1
    ? `<div class="sbp-scale-note" style="margin-top:10px;padding:8px 10px;background:var(--os-inset);border-radius:var(--os-r-field);font-size:12.5px;color:var(--os-ink);line-height:1.45;">ℹ Automatically normalized per copy from total quantity of <strong>${qty}</strong>: single-copy height is <strong>${formattedHeight} ${escapeHtml(dimUnit)}</strong> and weight is <strong>${formattedWeight} ${escapeHtml(weightUnit)}</strong>.</div>`
    : '';

  draw(preview, `
    <div class="sbp-spec-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;background:var(--os-tile);border:1px solid var(--os-hair);border-radius:var(--os-r-field);padding:10px 12px;">
      <div class="sbp-spec-item" style="display:flex;flex-direction:column;gap:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">Dimensions (Per Copy)</label>
        <span style="font-family:var(--os-font);font-size:14px;font-weight:700;color:var(--os-ink);">${length} × ${width} × ${formattedHeight} ${escapeHtml(dimUnit)}</span>
      </div>
      <div class="sbp-spec-item" style="display:flex;flex-direction:column;gap:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">Weight (Per Copy)</label>
        <span style="font-family:var(--os-font);font-size:14px;font-weight:700;color:var(--os-ink);">${formattedWeight} ${escapeHtml(weightUnit)}</span>
      </div>
      <div class="sbp-spec-item" style="display:flex;flex-direction:column;gap:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">Customs Value (CAD)</label>
        <span style="font-family:var(--os-font);font-size:14px;font-weight:700;color:var(--os-ink);">${customsVal ? customsVal.toFixed(2) + ' CAD' : '—'}</span>
      </div>
      <div class="sbp-spec-item" style="display:flex;flex-direction:column;gap:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">HS Tariff Code</label>
        <span style="font-family:var(--os-font);font-size:14px;font-weight:700;color:var(--os-ink);">${escapeHtml(hsCode || '—')}</span>
      </div>
      <div class="sbp-spec-item" style="display:flex;flex-direction:column;gap:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">Default Incoterm</label>
        <span style="font-size:13px;font-weight:600;color:var(--os-ink);">${escapeHtml(incoterm || 'Auto')}</span>
      </div>
      <div class="sbp-spec-item" style="grid-column:1 / -1;display:flex;flex-direction:column;gap:2px;border-top:1px solid rgba(255,255,255,0.06);padding-top:6px;margin-top:2px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--os-muted);">Customs Description</label>
        <span style="font-size:13px;color:var(--os-second);font-weight:500;">${escapeHtml(customsDesc || 'Printed books')}</span>
      </div>
    </div>
    ${scalingNote}
  `);
}

/**
 * Confirm and save the current specifications to the selected book record in the catalog.
 */
async function confirmSaveBookPreset() {
  const targetId = $('sbp-target-book')?.value;
  if (!targetId || !BOOKS[targetId]) {
    showToast('Please select a book to save these specifications to', 'warn');
    return;
  }

  const book = BOOKS[targetId];
  const qty = Math.max(1, parseInt($('sp-qty')?.value || '1', 10));
  const length = parseFloat($('sp-length')?.value || '0');
  const width = parseFloat($('sp-width')?.value || '0');
  const totalHeight = parseFloat($('sp-height')?.value || '0');
  const dimUnit = $('sp-dim-unit')?.value || 'cm';
  const totalWeight = parseFloat($('sp-weight')?.value || '0');
  const weightUnit = $('sp-weight-unit')?.value || 'kg';
  const customsVal = parseFloat($('sp-customs-value')?.value || '0');
  const customsDesc = $('sp-customs-description')?.value?.trim() || '';
  const hsCode = $('sp-customs-hs')?.value?.trim() || '';
  const incoterm = $('sp-incoterm')?.value || 'auto';

  if (!length || !width || !totalHeight || !totalWeight) {
    showToast('Please specify valid length, width, height, and weight values', 'warn');
    return;
  }

  await saveBookParcel(targetId, {
    length, width, dimUnit, weightUnit, hsCode, customsDesc, customsVal, incoterm,
    height: Math.round((totalHeight / qty) * 100) / 100, weight: Math.round((totalWeight / qty) * 10000) / 10000,
  });

  // Update book preset dropdown selection
  const presetSelect = $('ship-preset-book');
  if (presetSelect) presetSelect.value = targetId;

  closeM('save-book-preset');
  showToast(`✓ Saved shipping preset to ${book.title}`, 'ok');
}

/** Keep what one copy of a book measures and weighs, packed. */
async function saveBookParcel(bookId, { length, width, height: singleHeight, weight: singleWeight, dimUnit = 'cm', weightUnit = 'kg', hsCode = '', customsDesc = '', customsVal = 0, incoterm = '' }) {
  const book = BOOKS[bookId];
  book.shipLength = length;
  book.shipWidth = width;
  book.shipHeight = singleHeight;
  book.shipDimUnit = dimUnit;
  book.shipWeight = singleWeight;
  book.shipWeightUnit = weightUnit;
  if (hsCode) book.shipHsCode = hsCode;
  if (customsDesc) book.shipCustomsDesc = customsDesc;
  if (customsVal) book.shipCustomsVal = customsVal;
  if (incoterm) book.shipIncoterm = incoterm;

  // Update base specifications cache
  shippoBaseSpecs = {
    length,
    width,
    height: singleHeight,
    dim_unit: dimUnit,
    weight: singleWeight,
    weight_unit: weightUnit
  };

  // Sync with Firestore & localStorage
  try {
    await saveCatalogWithDeletions();
    writeJson('lm-catalog-backup', BOOKS);
  } catch (err) {
    console.error('Error saving book preset:', err);
  }
}

function updateShippoBaseSpecsFromInputs() {
  shippoBaseSpecs.length = parseFloat($('sp-length').value) || 0;
  shippoBaseSpecs.width = parseFloat($('sp-width').value) || 0;
  shippoBaseSpecs.dim_unit = $('sp-dim-unit').value;
  shippoBaseSpecs.weight_unit = $('sp-weight-unit').value;

  const qty = Math.max(1, parseInt($('sp-qty').value) || 1);
  const currentHeight = parseFloat($('sp-height').value) || 0;
  const currentWeight = parseFloat($('sp-weight').value) || 0;

  shippoBaseSpecs.height = currentHeight / qty;
  shippoBaseSpecs.weight = currentWeight / qty;
}

/**
 * Restack the box for `qty` copies: height and weight are per-copy figures held
 * in shippoBaseSpecs and multiplied here, so the parcel grows with the order.
 *
 * Split out of onShippoQuantityChange so the automated prefill can set a
 * quantity read off an order without also firing the toast that belongs to a
 * publisher typing in the box themselves.
 */
function scaleShippoSpecsForQty(qty) {
  const copies = Math.max(1, parseInt(qty, 10) || 1);
  const heightInput = $('sp-height');
  const weightInput = $('sp-weight');
  if (heightInput) heightInput.value = parseFloat((shippoBaseSpecs.height * copies).toFixed(2));
  if (weightInput) weightInput.value = parseFloat((shippoBaseSpecs.weight * copies).toFixed(2));
  updateShippoCustomsTotalHint();
  return copies;
}

const WEIGHT_TO_G = { g: 1, kg: 1000, lb: 453.59237, oz: 28.349523125 };

function onShippoWeightUnitChange(selectEl) {
  const newUnit = selectEl?.value || 'kg';
  const prevUnit = selectEl?.dataset?.prevUnit || shippoBaseSpecs.weight_unit || 'kg';
  const input = $('sp-weight');
  if (input && prevUnit !== newUnit && WEIGHT_TO_G[prevUnit] && WEIGHT_TO_G[newUnit]) {
    const val = parseFloat(input.value);
    if (Number.isFinite(val) && val > 0) {
      const converted = (val * WEIGHT_TO_G[prevUnit]) / WEIGHT_TO_G[newUnit];
      input.value = String(parseFloat(converted.toFixed(newUnit === 'g' ? 0 : 2)));
    }
  }
  if (selectEl) selectEl.dataset.prevUnit = newUnit;
  updateShippoBaseSpecsFromInputs();
}

function onShippoDimUnitChange(selectEl) {
  const newUnit = selectEl?.value || 'cm';
  const prevUnit = selectEl?.dataset?.prevUnit || shippoBaseSpecs.dim_unit || 'cm';
  if (prevUnit !== newUnit) {
    const factor = prevUnit === 'cm' && newUnit === 'in' ? 1 / 2.54 : (prevUnit === 'in' && newUnit === 'cm' ? 2.54 : 1);
    for (const id of ['sp-length', 'sp-width', 'sp-height']) {
      const el = $(id);
      const val = parseFloat(el?.value);
      if (el && Number.isFinite(val) && val > 0) {
        el.value = String(parseFloat((val * factor).toFixed(2)));
      }
    }
  }
  if (selectEl) selectEl.dataset.prevUnit = newUnit;
  updateShippoBaseSpecsFromInputs();
}

function onShippoQuantityChange() {
  if (($('sp-qty')?.value || '').trim() === '') return;
  const qty = scaleShippoSpecsForQty($('sp-qty')?.value);
  showToast(`✓ Scaled specs for ${qty} ${qty === 1 ? 'copy' : 'copies'}`);
}

export {
  confirmSaveBookPreset,
  getBookPresetSpecs,
  onShippoBookPresetChange,
  onShippoDimUnitChange,
  onShippoQuantityChange,
  onShippoWeightUnitChange,
  openSaveBookPresetModal,
  renderSaveBookPresetPreview,
  resolveBookPresetSpecs,
  saveBookParcel,
  scaleShippoSpecsForQty,
  setShippoBaseSpecs,
  updateShippoBaseSpecsFromInputs,
};
