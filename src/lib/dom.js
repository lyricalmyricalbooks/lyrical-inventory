// The one short way to reach an element by its id.

/** @param {string} id @returns {any} */
export const $ = (id) => document.getElementById(id);

/** Write a figure into the element with this id, when it is on the page. */
export function setFigure(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
}
