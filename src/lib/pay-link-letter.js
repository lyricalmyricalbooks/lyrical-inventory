// "Please add the link I should pay you back through": plain steps, and a link that drops the author straight on the box.
// The Expenses page puts it in an email of the owner's own; the assistant sends it from the shop's address.
export function payLinkLetter(book) {
  const url = `${location.origin}${location.pathname}?setup=paylink`;
  const first = (book.author || '').split(' ')[0] || 'there';
  return {
    subject: `Add your payment link — ${book.title}`,
    body: `Hi ${first},\n\nI'd like to pay you back for your expenses on ${book.title}, but I don't have a payment link for you yet.\n\nIt takes a minute:\n1. Open this link and sign in: ${url}\n2. Paste your PayPal.me link or Interac email into the "Your payment link" box.\n3. Press Save.\n\nThat's it — I'll send the money there.\n\nThanks!`,
  };
}
