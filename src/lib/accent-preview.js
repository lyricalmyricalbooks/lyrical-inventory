// Showing a colour on the pop-up it is being picked in.
import { getAccentFillPair, getPaperSafeText, hexToRgba } from './color.js';

/** Paint a pop-up in the colour being picked, before it is saved. */
export function updateModalAccentPreview(inputEl) {
  const modal = inputEl?.closest('.modal');
  if (!modal) return;
  const color = inputEl.value;
  const pair = getAccentFillPair(color);
  modal.style.setProperty('--local-accent', color);
  modal.style.setProperty('--local-accent-bg', hexToRgba(color, 0.1));
  modal.style.setProperty('--local-accent-text', getPaperSafeText(color));
  modal.style.setProperty('--local-accent-fill', pair.fill);
  modal.style.setProperty('--local-accent-contrast', pair.label);
}

/** Follow the colour pickers of these pop-ups. @param {string[]} ids */
export function watchAccentPickers(ids) {
  for (const id of ids) {
    const input = document.getElementById(id);
    input?.addEventListener('input', () => updateModalAccentPreview(input));
  }
}
