// Each sales channel's colour and name, the same on every chart and list.
// Fixed colour per sales channel so the eye can track a channel across the
// chart, the stacked book bars and the legend dots. Unknown channels get a
// stable colour hashed from a small fallback palette.

/* Channel identity colours for the sales-by-channel rows.
 *
 * These are deliberately NOT the Riso brand fills. A brand fill is chosen to
 * look right behind ink; a categorical series colour has to stay TELLABLE
 * APART, including for colour-blind readers, and the two goals conflict. Flare
 * red sits within ΔE 2-3 of every other warm hue under protan/deutan, and the
 * brand yellow reads at 1.4:1 on newsprint. Six riso fills measured as two
 * near-identical blues and an invisible yellow.
 *
 * So this is a colour-vision-safe set (Okabe-Ito), validated rather than
 * eyeballed, in a FIXED order — a channel keeps its colour when a filter
 * changes how many channels are showing.
 *   light: every check passes.
 *   dark:  chroma, colour-blind separation (ΔE 9.6), normal-vision separation
 *          (ΔE 16.4) and contrast (all >= 3:1) pass; three swatches sit a little
 *          above the ideal lightness band, which costs no legibility. Re-stepping
 *          them into that band forced two channels back under the
 *          tell-apart threshold, which is the worse trade.
 *
 * Colour is reinforcement here, never the only cue: each row carries the channel
 * name as text, an aria-label, and its own track, and the bars never touch.
 */
const CHANNEL_COLORS = {
  'in person': '#D55E00', 'consignment': '#CC79A7', 'website': '#0072B2',
  'direct': '#009E73', '': '#009E73', 'book fair': '#E69F00', 'gratuity': '#56B4E9',
};

/* A channel outside the set above folds into one neutral "other" rather than
 * being given a generated hue. Hashing a name into a colour looks like identity
 * and is not: two unknown channels could collide, and the same channel could
 * land next to a named one it is indistinguishable from. The row is labelled by
 * name either way, so nothing is lost. */
const CHAN_OTHER = '#6B655B';

export function channelColor(chan) {
  const k = (chan || '').toLowerCase().trim();
  return CHANNEL_COLORS[k] != null ? CHANNEL_COLORS[k] : CHAN_OTHER;
}

export const chanLabel = (chan) => (chan && chan.trim()) ? chan : 'Direct';
