# The phone app

Below 769px the publisher gets screens made for a phone instead of the desktop layout squeezed onto one: Today, Books, Shops and Money along the bottom, and Sell one tap away. The owner set this direction on 2027-01-01. New things for phones follow it.

It reads the same books as the desktop layout and saves through the same steps, so there is one rule for stock and one for money. An author keeps the page they know.

## How it is put together

- `src/app/phone-door.js` decides whether this device gets it and fetches it (`src/app/phone/`, its own file, so a desktop never downloads it).
- `index.js` lists the screens and sheets and starts and stops the app. `shell.js` draws them. `nav.js` keeps the steps back, so the phone's own Back button works.
- One file for each place: `today.js`, `sell.js`, `books.js`, `shops.js`, `money.js`, `orders.js`, `history.js`, `more.js`. A screen is a function that returns markup and changes nothing.
- `press.js` holds what a button does. It calls the app's own steps (`src/actions/`, `src/features/`) and never works out stock or money itself.
- `kit.js` has the parts (rows, cards, buttons, covers), `shelf.js` the numbers that several screens show, `icons.js` the icons.
- The desktop layout stays behind it, out of reach, with its books and its saving at work. A page with no phone screen yet opens in `frame.js`: the old page under the phone app's top bar.

## Adding a screen

1. Write the function in the file for its place. It returns `{ hd, bd, ft }`: top bar, page, and the bar with the one main button.
2. Add it to `SCREENS` (or `SHEETS`) in `index.js`. Open it with `to('name', 'arg')`, or `sheet('name', 'arg')`.
3. Put anything that saves in `press.js`, over the step the desktop uses. If that step is written inside a form, move it out of the form first, so both call it.
4. Say "Saved" with an Undo that calls the app's own way back.
5. Add it to the lists in `tests/phone-app.test.js` and `scripts/e2e/phone-app.mjs`. The second one fails when something runs off the side at 390 or 360 wide.

## Look

`src/styles/pages/phone.css`. Colours and type come from `one-style.css`; the sizes and curves that only a phone needs are the `--ph-*` values at the top of the sheet. Every rule starts with `.ph`, so nothing reaches the desktop layout. Rows are 48px high or more, the main button sits under the thumb, and a colour means something needs the owner.

There are no photos of the books in this app, so a cover is drawn from the title.

## Back to the old layout

More, then "Use the old layout", on that device only (`lm:phone-view` = `old`). The old layout's More menu has the way back. The browser walks and pictures made before the phone app also use the old layout; `?ls=lm:phone-view=new` opens the phone app there (`scripts/phone-shots/shots-entry.js`).
