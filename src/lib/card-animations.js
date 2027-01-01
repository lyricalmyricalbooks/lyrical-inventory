// Play the cards' entrance again when the page changes, without making the browser lay the page out.
// Restarts the entrance animation on the cards now on screen. It used to set
// each card's animation to none and read its height, which made the browser
// lay out the whole page once per card: seconds on a book with many stores and
// over two minutes on All books, on a phone. Restarting the running animation
// itself needs no layout at all. Cards in hidden panels don't animate.

export function triggerCardAnimations() {
  const cards = document.querySelectorAll('.tab-panel.active :is(.card, .kpi, .metric-banner, .stock-block, .store-card, .stock-alert), #tab-all-overview :is(.card, .kpi, .metric-banner, .stock-block, .store-card, .stock-alert)');
  cards.forEach(card => {
    for (const anim of card.getAnimations?.() || []) {
      if (/** @type {CSSAnimation} */ (anim).animationName === 'cardEntrance') { anim.cancel(); anim.play(); }
    }
  });
}
