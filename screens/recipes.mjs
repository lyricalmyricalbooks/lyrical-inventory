// recipes: written steps to a screen that pressing around can't find, { page, name, do: async (page, { settle }) }.
// (The sub-tabs are written for you in app.mjs.) Why the rest can't be opened is printed beside each in missed.json:
// by a part of its list name (cantOpen), or else by its kind (byKind). Look at those by hand.
export default {
  recipes: [],
  cantOpen: {
    "[more-sheet]": "phone only: the side menu behind the phone's menu button",
    "[metric-banner-overlay]": "decoration inside a figure card, not a pop-up of its own",
    "[sheets-setup": "a card on the Google Sheet settings page, shown only before a sheet is connected",
    "[m-reminder-review]": "needs an overdue invoice to review",
    "[c-send-overlay]": "shows only while a consignment is sending",
    "[tc-folder-drawer]": "needs a receipt folder",
    "[email-preview-drawer]": "needs real Gmail results, and the practice copy has no network",
    "src/agent/": "the assistant, which needs its AI connection (no paid AI here)",
    "[cp-label-modal": "needs a label bought from Canada Post",
    "bank-enterprise-view": "needs bank statement lines, which the made-up books don't hold",
    "[scan-overlay]": "needs a camera",
    "[dialog]": "needs a camera",
    "batch-shipping": "printed label sheet, opens in its own window",
    "[overlay thanks-overlay]": "shows only just after a sale is saved",
    "[thanks-riso]": "shows only just after a sale is saved",
    "[help-q]": "a Help answer: the finder leaves them closed until Help is searched",
  },
  byKind: {
    ask: "a question behind a delete, send or save button, asked only about a particular record",
    fold: "a fold inside a panel that needs a particular record or setup state",
    menu: "a menu that opens from a record or field the finder didn't reach",
    popup: "needs a particular record or action the made-up books don't offer",
    tab: "a tab shown only at another screen size or in another state",
  },
};
