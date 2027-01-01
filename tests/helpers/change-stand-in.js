// A test that runs one function on its own gives it these in place of changeBook and changeOrders: the change is made
// to the test's records and the test's own saveState is told once. What the real ones promise is in
// tests/change-book.test.js.
export function changeStandIn({ states, saveState, BOOKS = {} }) {
  const changeBook = (bookId, _what, change) => {
    const result = change(states[bookId], BOOKS[bookId]);
    return { result, saved: result?.ok === false ? Promise.resolve() : new Promise((done) => { done(saveState(bookId)); }) };
  };
  const changeOrders = (found, what, change) => Promise.all([...new Set(found.map((f) => f.bookId))].map((bookId) =>
    changeBook(bookId, what, () => { found.filter((f) => f.bookId === bookId).forEach((f) => change(f.entry, f)); }).saved));
  return { changeBook, changeOrders };
}
