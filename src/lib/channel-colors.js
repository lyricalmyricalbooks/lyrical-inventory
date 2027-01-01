// Each sales channel's colour and name, the same on every chart and list.
// Fixed colour per sales channel so the eye can track a channel across the
// chart, the stacked book bars and the legend dots. Unknown channels get a
// stable colour hashed from a small fallback palette.

/* The Colophon pastels, by the owner's choice (1 January 2027): every colour is a `--viz-*` token in
 * styles/base.css, so night mode gets its own brighter set. Two pastels sit close together for a colour-blind reader,
 * which is why colour is never the only cue: each row carries the channel's name as text, an aria-label and its own
 * track, and the bars never touch.
 *
 * A channel keeps its colour when a filter changes how many channels are showing. */
const CHANNEL_COLORS = {
  'in person': 'var(--viz-mint)', 'website': 'var(--viz-sky)', 'direct': 'var(--viz-apricot)', '': 'var(--viz-apricot)',
  'book fair': 'var(--viz-lilac)', 'fair': 'var(--viz-lilac)', 'stripe': 'var(--viz-ink)', 'consignment': 'var(--viz-green)',
  'gratuity': 'var(--viz-pale)',
};

/* A channel outside the set above folds into one neutral "other" rather than
 * being given a generated hue. Hashing a name into a colour looks like identity
 * and is not: two unknown channels could collide, and the same channel could
 * land next to a named one it is indistinguishable from. The row is labelled by
 * name either way, so nothing is lost. */
const CHAN_OTHER = 'var(--viz-other)';

export function channelColor(chan) {
  const k = (chan || '').toLowerCase().trim();
  return CHANNEL_COLORS[k] != null ? CHANNEL_COLORS[k] : CHAN_OTHER;
}

export const chanLabel = (chan) => (chan && chan.trim()) ? chan : 'Direct';
