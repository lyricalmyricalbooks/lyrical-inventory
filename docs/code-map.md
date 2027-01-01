# The map of the code

Written by `npm run map` from the note at the top of each file. Change the note, not this page.

## src/

Starting the app.

- `firebase.js` Connects the app to Firebase
- `main.js` The app's start-up, and nothing else: it loads the parts, tells them about each other and starts them in order
- `test-profile-boot.js` Imported first by main.js, so it runs before any other module reads device storage or makes a request

## src/app/

Joins it up: pages, sign-in, what the buttons may call.

- `actions.js` The named actions no single screen owns
- `app-frame.js` The app's frame for a publisher and for an author, before any figures are in it
- `boot.js` After sign-in: the settings and the books are read, then the checks that run while the app is open are started
- `helper-desk.js` The shop helper's desk: fetched once the publisher opens Intelligence or has it switched on, and told what the app knows
- `integrations.js` The connected services in Settings: which sections are folded, and Check now
- `load-books.js` Reading the books from the cloud, and following what other devices change in them
- `move-to-firestore.js` Moving a book, or every book, from the old database to the new one and back
- `page-names.js` The functions a button or a field on the page may call by name (see lib/actions.js), file by file
- `pages.js` Going from page to page, and from book to book
- `phone-door.js` The way in to the phone app (./phone/index.js): its own screens for a phone, in place of the desktop layout below 769px
- `pop-ups.js` How every pop-up closes: a tap outside it, Esc, or the phone's back gesture, asking first about unsaved typing
- `repaint.js` Drawing the page on screen again after something changed: only the page being looked at, and once for a burst of changes
- `screens.js` Every screen another screen may ask to draw itself or open a record (see core/screens.js)
- `sign-in.js` Who is signing in, and what opens for them: every book for the publisher, one book for its author, the door for anyone else
- `startup-preview.js` The first thing on screen on a device that has opened the app before: the copy it already holds, marked as updating

## src/app/phone/

The phone app: its own screens below 769px.

- `books.js` Books: how many of each are here, and one book's whole story
- `frame.js` A page of the desktop app, shown as it is under the phone app's top bar
- `history.js` Every sale, a day at a time, across all the books: one row for one customer, however many books they took
- `icons.js` The phone app's own pictures: simple lines on a 24 by 24 square. kit.js draws them
- `index.js` The phone app: Today, Books, Shops and Money along the bottom, and Sell one tap away. phone-door.js fetches it on a phone
- `kit.js` The parts every phone screen is made of, as text for the page
- `money.js` Money: what was kept this month, receipts to file, invoices, and what each artist is owed
- `more.js` Everything else: every tool the desktop has, by name; what runs out; and the fairs
- `nav.js` Moving around the phone app
- `orders.js` Website orders: what came in by itself, older ones found in the email, and the check that every book's records are where they belong
- `press.js` What every button on the phone's screens does. index.js puts these on the page by name
- `sell.js` Sell: it fills the screen, with no menus
- `shelf.js` What the phone screens read out of the books: the titles, the shops across every book, and a month's money
- `shell.js` What holds the phone's screens: the layers that slide, the dock, the sheet that comes up, and the message with Undo
- `shops.js` Bookshops: what they owe, what they hold, and the visit itself
- `today.js` Today: one thing at a time, what sold, the fair that is next

## src/actions/

What may be done to a book, always through changeBook.

- `change-book.js` The one way to change a book's records: a sale, a void, copies to a shop, a payout, an expense
- `change-orders.js` Changing what a sale says about its parcel: sent or not, tracking, postage, address
- `consignment-moves.js` Consignment moves: copies going to a shop, a shop's sale, copies coming back, and voiding any of those
- `invoice-paid.js` Money from a shop: one of its sales paid, or an invoice with every sale on it, and either of those made owed again
- `sales-ledger.js` The sale ledger: the one way a sale enters or leaves a book's history

## src/core/

The books, saving, who is signed in.

- `applied-orders.js` The order numbers already in the books, so an order is never recorded twice
- `book-payment-settings.js` Each book's payment link and printing cost, and the ways to pay the website offers, as saved in the shared settings
- `book-saves.js` The one way a book reaches the cloud. saveState sends the book on screen, or leaves the change waiting on this device (waiting-changes.js) when the cloud can't be reached; sendWaitingChanges sends what waited
- `catalogue-refresh.js` Reading the catalogue again, with the payment links and costs kept beside it
- `catalogue.js` The catalogue: every book's details, loaded and saved as one document
- `cloud-copy.js` What this device knows of each book's copy in the cloud: what it last held, when it was last written, and the copy the screen was built on
- `exchange-rates.js` Exchange rates: today's, and the one published for a given day
- `financials.js` A year's money, worked out from the books: what came in, what it cost, and the authors' share
- `gmail-call.js` Asking Gmail for something, through the cloud service when it is on and the owner's Google Sheet script when it is not
- `invoice-records.js` Finding an invoice in the books, and the invoice settings kept on this device
- `lazy-screens.js` Screens fetched the first time they are opened, so the app starts sooner
- `missing-rates.js` Rates the books are still waiting on: each foreign sale's own day, and expenses saved with no Canadian value
- `navigation.js` Moving around the app, and asking it to draw itself again
- `open-book.js` The one place a saved book is opened: read from the cloud, sent by another device, kept on this one, or waiting to upload
- `order-lookup.js` Finding an order without knowing which book it is in
- `recompute.js` Everything about a book that is worked out from its records: copies on hand, money taken, each channel's and each shop's totals, and the running count beside every line
- `saving-screen.js` What the page shows while books save
- `scanned-orders.js` The website orders the last Gmail scan found
- `screens.js` What one screen may ask of another: draw yourself again, or open this record
- `session.js` Who is using the app: the publisher, or an author locked to their own book
- `sheet-address.js` Where this shop's Google Sheet is, and which version of its script this app expects
- `sheet-queue.js` The one way a row reaches the publisher's Google Sheet: the list of rows waiting on this device, sending them one at a time, trying again after a failure, and the log of what happened to each
- `startup-state.js` How far this start has got: whether the figures on screen are still this device's own copy, and how long it took
- `store-ledger.js` Finding a bookshop and its sales in the open book, and marking a bookshop's sale paid
- `store.js` The books and their numbers: one home for the state every screen reads
- `stripe-memory.js` What the app remembers about Stripe: the key, and which payments were recorded or set aside
- `tax-book.js` The Tax Centre's own records: business expenses, subscriptions and settings
- `test-books.js` Is this book a practice one?
- `waiting-changes.js` The changes this device has made that the cloud doesn't have yet, kept so none is ever lost: in localStorage, in IndexedDB when that is full, and taken over from a tab that closed before its own were sent
- `website-sale.js` Whether the shop's own website sends its orders here, and what a sale from it may not do

## src/features/

One file per screen or job.

- `address-check.js` Where a parcel is going: checking the address can be delivered to, and suggesting streets as one is typed
- `all-books.js` The All books page: every book at a glance, on a computer and on a phone
- `app-search.js` One search box — publisher only
- `app-switch.js` The "Website · Inventory" switcher — publisher only
- `app-update.js` New versions of the app: offering one, switching to it, and "What's new"
- `attention.js` What needs doing, worked out from the books: the one answer behind the To-do tab, the landing page, the badges and the assistant
- `author-approvals.js` What an author sends in for approval, a sale or an expense: approve it into the book, or turn it down
- `author-links.js` The Stripe links an author pays their publisher through: one for each sale they collected, one for all of them, and one for the single net amount when money is owed both ways
- `author-money.js` Money an author is holding, as each side sees it: the author's "Money to send to your publisher" banner with its Pay buttons and thank-you, and the publisher's list of sales awaiting transfer
- `author-owed.js` The "author is owed" banner on a book, and the payment link an author is paid back with
- `author-settling.js` What happens when an author's money arrives: the sales they collected are marked received and counted as revenue, by hand or from their Stripe payment, including the two ways an author may keep part or all of a sale
- `author-slips.js` Tax Centre › Year end › Author slips: who was paid what, which CRA slip each author gets, and what to type in its boxes
- `backups.js` Copies of everything (Settings, Backups): the file saved to this computer once a day, the online copy made once a day, and putting everything or one book back from either
- `bank-check.js` Bank check: QuickBooks-grade enterprise transaction feed, money-in/deposits matching, statement-cycle reconciliation with period lock, multi-condition priority rules, multi-category/book splits, manual Find Match, and audit trail. 100%…
- `bank-shop-paid.js` A shop's payment matched on the Bank check also marks the consignment sales it pays for as paid, and taking the match back makes them owed again
- `batch-shipping.js` Several orders in one pass: check the addresses, price each box, buy the labels and print them together
- `bento.js` The pictures inside the bento tiles: a stock ring, small bar charts, book covers and line icons
- `bigcartel.js` Big Cartel — the storefront integration: connection settings, product and order sync, order-to-catalog matching, the address preview and copy tools, and the shipping-paid sync back into the ledger
- `book-accent.js` The open book's own colour
- `book-catalogue.js` The list of books in Settings › Catalogue, and the changes made to it from outside the book form: a detail taken from the website, a book the assistant adds, and removing one
- `book-currency.js` Changing a book's currency is not a cosmetic edit
- `book-expenses.js` A book's own expenses: the list with its totals and receipt pictures, the form's currency and category, removing one, and an author's request to be paid back
- `book-form.js` The Add book and Edit book form: its three steps, the running figures beside it, and saving it
- `book-menu.js` Choosing a book: the menu in the top bar
- `book-payments.js` What each book cost to make and how it can be paid for: the production cost and payment link of every book, and the payment methods accepted everywhere or for one book
- `booknet.js` BookNet — the page that keeps the book trade's listings in step with the app
- `bookshop-ledger.js` The consignment ledger under the bookshops: the table, its filter, its totals and its spreadsheet, and the Stores / Invoices / Ledger tabs a phone shows
- `bookshop-sales.js` What a bookshop sells, sends back and pays, and keeping its ledger rows, the order history and its invoices saying the same thing
- `bookshops.js` The Consignment tab's bookshops: their cards, adding, editing and removing one, and sending books to one shop or to several at once
- `canadapost-labels.js` Canada Post labels: buying one, showing, printing and downloading it, the past labels list, voiding, and handing the day's labels over
- `canadapost-rates.js` Canada Post prices for the parcel in the form, and the card they show on
- `carrier-accounts.js` Which couriers are connected, from the keys saved in Settings
- `cash-flow.js` The cash-flow chart and the month picked on it
- `channel-chart.js` Sales by channel over every book: the chart on All books, its currency, filter and search
- `chitchats.js` Chit Chats: prices, buying a label, bringing in labels bought on their site, and asking for a refund
- `cloud-costs.js` Settings › Cloud costs: what Google charges for each of the owner's projects
- `cloud-services.js` Lazy-loaded Folio screen: Settings › Cloud services Manages the Firebase Cloud Functions v2 backend: - Top status summary strip (Google account, Cloud Sheet, Email, Backend keys) - One-click Google Account OAuth for Gmail & Open Call -…
- `consignment-table.js` What every bookshop holds and owes, over every book: the table on All books
- `cost-drop.js` Dropping a receipt file on a cost, or on the Log a business expense form
- `cost-gaps.js` Costs with no record, costs that look misfiled, and the categories panel
- `customers-stat.js` How many people have bought, and how many came back: the line on All books
- `customers.js` Customers — the Customers tab: the de-duplicated buyer list and its filters, the opt-out (suppression) list, the curated mailing list, and in-app email campaigns (drafts, test sends, the paced send loop and its retry list)
- `customs.js` Parcels leaving the country: who pays the duty, the customs form's figures, the Zonos declaration and what the shop still needs before a real label
- `dashboard.js` The per-book dashboard: the headline numbers and channel mix (updateDash), the stock drift banner and allocation bar, the expenses and break-even blocks, the author's profit tiers, and the author money card that sits on it — what is owed…
- `edit-entry.js` Correcting a sale or a consignment line: the Edit pop-up, its save, voiding it, and counting stock again from the history
- `email-parts.js` The parts of an email a receipt can be read from: its words, its attachments, or the email itself kept as a page
- `email-receipt-read.js` Reading the receipts out of the ticked emails
- `email-receipt-state.js` What the email receipt screens share while the app is open: the emails found, the ones ticked, and the receipts read from them that still wait for a look
- `email-receipts.js` The Email receipts window: pasting or dropping an email, the receipts waiting for a look, and filing them as expenses
- `expense-card.js` The book page's card of expenses an author is waiting to be paid back
- `expense-form.js` The expense form, and dropping a receipt file on it
- `fair-kit.js` Fair kit — the paper a stall needs: the packing list, the price sign, the pay-by-phone codes and the tally sheet, and the one window they print from
- `fair-setup.js` Fair set-up: the register's "Fair kit" page
- `gmail-receipts.js` Searching Gmail for receipts, ticking emails, previewing them, and saving their files without the assistant
- `gratuity.js` Gifted copies: logging one, and filling in the cost of gifts logged before costs were kept
- `gst-return.js` Tax Centre › Year end › GST/HST: the return on the CRA's own lines, with the sales and receipts behind each one, and a list of receipts whose tax was never written down
- `header-figures.js` The three figures at the top of the page: copies on hand, sales, and copies at bookshops
- `header-menus.js` The top bar's menus and the account menu at the foot of the side bar: one open at a time, closed by a click elsewhere
- `help-page.js` The Help page: two guides (artist and publisher) on one page, plus a word search
- `history-page.js` A book's History: every sale and consignment movement in date order, searched, filtered and checked against the book's totals
- `income-tax.js` Tax Centre › Year end › Income tax: the year on the CRA's own lines, with the sales, costs and author payments behind each one
- `intel.js` The Intelligence panel — ask the books a question in plain English
- `inventory-valuation.js` Inventory valuation — the publisher's stock-asset report (cost basis and retail value of every unsold copy, on hand and out on consignment), its CSV and printable versions, and the inventory adjustment form that records a write-off or a…
- `invoices.js` Invoices — the publisher's invoices inside the Consignment tab: the invoice template settings, the exact-amount Stripe payment link per invoice (also used by the register and the fair kit for their QR codes), invoices that span several…
- `kept-all.js` A sale whose author kept all the money: recording that the publisher's share has since come in
- `label-refunds.js` Asking a carrier for a label's money back, and noting when it arrives
- `ledger-checks.js` Tax Centre › Checks › "Mistakes and double charges": the findings from src/lib/ledger-checks.js as cards the owner can act on, put off or wave away
- `letterhead.js` Settings, Letterhead: a letter on the press's own stationery, kept on this device, previewed as it is typed, and printed
- `manual-sale.js` Record a sale by hand: what the form offers, its price in the book's currency, and saving it (or sending an author's for approval)
- `money-links.js` One way for any money page to say "open this exact record": the right page, the right sub-tab, scrolled to the row and picked out for a moment
- `money-openers.js` Following money from one page to the record behind it: each kind of link, and the page it opens
- `more-sheet.js` The phone's bar along the bottom, and the sheet behind its More button
- `needs-you.js` The one line at the top of every page that says what is waiting for the owner, in place of the old banners
- `notifications-panel.js` The notification history: the bell and its count, the window that lists everything, the latest few on the landing page, and where a pressed phone notification leads
- `opencall.js` Open Call — the submissions pipeline for a call for contributors: intake, per-stage email templates and sends, reply scanning, the review inbox, and the bulk send/remove tools
- `order-prefill.js` Picking an order fills in its parcel and gets its prices, without another click
- `page-head.js` The top of every page: its name, then one line under it saying what the page is for
- `parcel-size.js` The box and its weight: each book's saved parcel, changing units, and growing the parcel with the number of copies
- `parcel-watch.js` Following posted parcels to the door, and saying when one arrives or is stuck
- `payment-qr.js` QR codes people scan to pay: one book's code with its own price and currency, every book's on the QR codes page, and the author's own
- `payment-reminders.js` Chasing a late invoice: the automatic reminder, the heads-up the day before, the review list, the test email, and the by-hand buttons on an invoice
- `payments-list.js` The Payments page: which Stripe payments have not yet made it into the books
- `pending-expenses.js` Costs still to confirm: adding, snoozing and confirming them
- `phone-forms.js` Forms on a phone: a choice of a few becomes a row of buttons, and long parts fold away
- `pos-books.js` Register-only books: books that exist only at the Point of Sale (a zine, a friend's title on the table) with their own price, accent and Stripe payment link
- `pos.js` The register: the Point of Sale tab and Fair Mode on a phone
- `postage-import.js` Bringing in postage bought through Shippo: labels, receipts, refunds and what each one really cost, by hand or by the check that runs while the app is open
- `postage-links.js` Which order each postage cost belongs to: linking, setting aside, clearing copies of the same label, and recording a website order the books are missing
- `postage-match.js` Postage bought at a counter, matched to the order it was for: the worklist, reading a receipt for its name and tracking number, and the link itself
- `postage-sweeps.js` Labels bought outside the app, found on a timer: asking Canada Post what was bought, and reading the carriers' emails for the rest
- `practice-books.js` The Test Profile: a separate copy of the app with sample books, for trying things out
- `production-cost.js` "Add up printing costs": pick recorded expenses in the Add or Edit book form, and use their total as the book's production cost
- `profit-settings.js` Settings, Books and profit: how a book's sales are shared with its author, stage by stage, with a try-it-out preview
- `quick-log.js` Quick log: say (or type) what happened — "log a gratuity for the Hound" — check the card, press Log it
- `receipt-ai.js` Asking the AI to read a receipt: preparing the picture, the questions, and making sense of the answer
- `receipt-batch.js` Entering many receipts at once
- `receipt-camera.js` Taking a picture of a receipt with the camera
- `receipt-duplicates.js` Whether a receipt is for a cost that is already in the books
- `receipt-export.js` Downloading every receipt as one ZIP
- `receipt-files.js` Where a receipt's file is kept: this device, the receipt folder and the cloud, and opening it again
- `receipt-finder.js` Receipts found in Gmail: the search, the list to check, and filing them as costs
- `receipt-folder.js` The receipt folder on this computer: connecting it, asking for permission again, and relinking files it lost
- `receipt-organizer.js` Loose scans in the receipt folder: reading them and filing each one with its expense
- `receipt-reclaim.js` Moving receipts from the cloud to this computer's folder, and the list of uploads still waiting
- `receipt-review.js` Receipts waiting for a yes: what is a duplicate, and what belongs to a subscription or a postage label already filed
- `receipt-scan.js` Scanning one receipt into the expense form, and the review of what it read
- `receipt-sweep.js` The inbox sweep: looks through new email for receipts and keeps the ones it found for review
- `receipt-vault.js` The receipts vault: where every receipt is kept, the gallery and the picture viewer
- `receipt-waiting.js` Receipts found in email that are waiting to be looked at, kept on this device until they are
- `receipts-door.js` The way in to receipts (./receipts.js): reading them, importing them from email, the receipts folder and filing them
- `receipts.js` Receipts: the on-demand front door, and the receipt finder
- `records-export.js` Every book's sales, consignment records and expenses as one spreadsheet (Settings, Backups, Download spreadsheet)
- `review-inbox.js` Review inbox — the one place the receipts and shipping labels the app found on its own are looked at, one at a time
- `role-view.js` What the frame around a page shows a publisher and an author: the buttons, the line under the title, the figures at the top
- `sales-import.js` Bringing in sales from a spreadsheet: read the file, settle its dates, show what is new, record it, and take it back if it was wrong
- `send-email.js` Sending one email through whichever mail service is connected
- `settings-home.js` Settings: the All settings list, and moving between its parts
- `sheet-restore.js` Putting a book's records back from the Google Sheet, and clearing a book
- `sheets-bridge.js` The Google Sheet page: the "Sync all data" push, the log on screen, the test and verify buttons, the rows each book should have on the sheet, the e-mails the Apps Script sends, and the lazily fetched copy of that script for the "Connect…
- `sheets-connection.js` The Google Sheet: connecting it, knowing whether it is up to date, and sending what waited once it can be reached
- `sheets-simulator.js` Google Sheets sandbox simulator — what the practice (test) book writes to instead of a real spreadsheet
- `ship-form-values.js` What the label form holds: the address parcels are sent from, and whether anything has changed since prices were asked for
- `ship-queue.js` Orders waiting to be posted, and the list of addresses the form can be filled in from
- `shipping-costs.js` The shipping costs page: what customers paid for shipping against what postage cost, its filters, the by-hand fixes to an order's postage, and the profit, carrier, region and weight tables
- `shipping-door.js` The way in to Shipping (./shipping.js), the app's largest screen
- `shipping-filters.js` Which orders the postage page is showing: its filters, its search and its page number
- `shipping-followups.js` After an order is recorded: orders still waiting to be posted, and whether what customers pay for shipping covers what it costs
- `shipping-form.js` The parts of the shipping form every carrier shares: who it is from, the country lists, the connection line at the top and the four steps
- `shipping-ledger.js` The shipping ledger: one row an order, with its postage, its tracking and the address check that can be run on it or on all of them
- `shipping-orders.js` The few questions about shipping that other screens ask while they draw: which orders exist, which labels are waiting, what an order's postage line says
- `shipping-prices.js` What to charge for shipping: the suggested prices worked out from past postage, the price box for each region, and the what-if sliders
- `shipping.js` Shipping — the shipping form, the orders to ship, and keeping postage and orders in step
- `shippo-labels.js` Buying a label through Shippo and recording it on the order and in expenses
- `shippo-rates.js` Getting prices for a parcel: what the form still needs before it can quote, the carrier tiles, the Shippo quote itself, and what to charge the customer
- `shop-box.js` A box for a shop that is running out: the mint line on its card, the pop-up to check it, and the line on the To-do list
- `stock-count.js` Tax Centre › Year end: the stock count for the tax return
- `stock-transfer.js` Moving copies between the publisher's shelf and the author's
- `store-next-step.js` The black button on a shop's card: the one next step for that shop
- `stripe-auto-sales.js` Card payments that record themselves: which ones may, writing them, the switch that turns it off, and the card-reader payments still to match
- `stripe-fees.js` Stripe fees: the yearly Stripe fees report (balance transactions pulled from Stripe and totalled by year and currency), filing those fees into the Tax Centre as business expenses, the fortnightly background sweep that does that filing on…
- `stripe-links.js` Making Stripe payment links: one for a book at its list price, one for any amount, and the "Make the link" button in the book form
- `stripe-payments.js` A Stripe payment and the sale it becomes: reading payments from Stripe, telling what each one is for, what was already recorded or set aside, and writing the sale to the right book
- `stripe-reversals.js` Card sales whose money went back: refunds and disputes read from Stripe, raised once each, and the publisher's one-tap reversal with its Undo
- `stripe-watch.js` The background Stripe check, every five minutes while the app is open: it settles invoices that were paid, hands card payments to stripe-auto-sales.js, refunds and disputes to stripe-reversals.js, and sums up the last market day
- `subscription-editor.js` Adding or changing a subscription, with its price changes over time
- `subscription-ideas.js` What the bank says about subscriptions: keeping them in step, and the ones it thinks are missing
- `subscriptions.js` The subscriptions list: what repeats, its summary, its filters and its price log
- `sync-review.js` Edits made on two devices at once
- `sync-status.js` What the app says about saving: the dot and word in the header and the side menu, the "not uploaded yet" chip, and the pill on the register and the phone home
- `tax-connections.js` Settings for the AI readers and the carriers: saving the keys, testing them, and the status pills
- `tax-dates.js` Tax reminders: the dates that apply to this shop, on Today, in To-do and on Tax Centre › Year end › Overview
- `tax-entries.js` Tax Centre — entering and correcting the ledger: the add-expense form, the phone receipt snap and AI receipt scan, the edit dialogs for expenses, sales, author payouts and trip assignments, removing a ledger line, the trip and category…
- `tax-ledger.js` The ledger tab: every sale and cost in one list, its filters and pages, and the spreadsheet of it
- `tax-pack.js` Tax Centre › Year end › Overview: the year's four big numbers, what is still missing, and one download with everything in it
- `tax-preflight.js` The check before tax season: what is still missing, and the full export
- `tax-rates.js` The Tax Centre's exchange rates on screen: the note while today's arrive, and filling in the ones sales still wait on
- `tax-records.js` The Tax Centre records other screens change without opening it: saving them, posting the subscription charges that are due, and what each trip cost
- `taxcentre-door.js` The way in to the Tax Centre (./taxcentre.js), which also draws the Receipts tabs and the keys in Settings
- `taxcentre.js` The Tax Centre: the on-demand front door, its tabs, and the overview it draws
- `theme-controls.js` Day and night mode: the Appearance buttons, and following the device while the choice is "Auto"
- `today-page.js` Today: what has sold so far, what is waiting to be sent to the cloud, and what bookshops owe
- `todo-actions.js` What the buttons on a to-do item do: open the thing it is about, or deal with it on the spot
- `todo-screens.js` Where the to-do list shows: its own tab, the landing page's rail with what has just happened, the "needs you" line on every page and the counts in the menu
- `tracking-check.js` Checking tracking numbers that are already on orders, and the Canada Post account they were bought on
- `trip-report.js` The printable report of one trip, with its receipts
- `trips.js` Trips: the list, choosing one for a cost, and creating or changing one
- `web-analytics.js` The Web Analytics page: the shop's visitor figures, shown from the analytics service's own shared page (Umami or Plausible), with five figures on top when the service answers
- `website-link.js` Website orders — the shop's website and this app, kept in step
- `website-orders.js` Website orders: the Gmail scan and the queue it fills
- `website-shipment.js` What the website has been told about an order's parcel
- `year-end.js` Tax Centre › Year end: the row of pages along the top, and whichever one is open

## src/agent/

The assistant.

- `answer-shape.js` How an answer is laid out
- `change-bank-saves.js` Saves what a change card says about the bank and the emailed receipts (change-bank.js), and takes it back
- `change-bank.js` Matching the bank and filing the emailed receipts, for the assistant's change card (change-rules.js)
- `change-rules.js` Putting right what is already in the books, and the money jobs around shops, invoices, authors and subscriptions
- `change-saves.js` Saves what a change card says (change-rules.js) once the owner has said yes, and takes it back
- `change-settings-saves.js` Saves a setting or a sorting rule from a change card (change-settings.js), and takes it back
- `change-settings.js` The settings of this app, for the assistant's change card (change-rules.js): what prints on invoices and letters, the reminder words, the shipping companies, the look, and the rules that sort costs and bank lines by themselves
- `change-words.js` The small readers every change shares (change-rules.js, bank-rules.js, settings-rules.js): what the AI wrote, made safe and plain, and how a card words an old value beside a new one
- `desk-actions.js` What each button on the assistant's pages does
- `desk-forms.js` What happens when a form on the assistant's pages is sent, or one of its fields changes
- `desk-jobs.js` The work behind the pages: opening a job, checking goals, asking, and keeping everything in step
- `desk-money.js` Quick log and the invoice or payment being checked: the card on the home screen, and keeping what was saved
- `desk-pages.js` The assistant's pages: goals, approvals, activity, settings and the list of what needs the owner
- `desk-parts.js` Small pieces of the assistant's pages that more than one of its files draws with
- `desk.js` The assistant, put together: what its files share, its buttons, and when its page and panel are drawn again
- `drawer.js` The assistant's side panel, and what it can tell about the record open behind it
- `entries.js` What happened, told in words and recorded in one go: sales, gifts, costs, copies to and from shops, a reprint, a new shop, book or fair
- `expense-op.js` Safe, idempotent execution engine for agent-approved book expenses
- `given-file.js` Reads a file the owner gives the Assistant, in this browser: the file itself is never sent anywhere
- `given.js` What the owner has given the assistant to read, standing above the box until it is sent: a spreadsheet, a saved message or a long paste
- `home.js` The assistant's page: Chat, Record and (on a phone) Your rules
- `invoice-actions.js` The invoice jobs the assistant can do without opening a screen: bill a shop's unbilled sales, mark an invoice paid, and take either one back
- `jobs.js` The bigger jobs: asked for once, laid out across both apps, with a yes for each part
- `journal.js` The assistant's own records: written on this device first, then sent to the cloud
- `lessons.js` What the owner marked wrong
- `mcp-bridge.js` External proposal access via standard MCP (2025-11-25)
- `money-card.js` The two cards he checks before money changes: a new invoice, and marking one paid
- `month-end-live-feeds.js` Pure read-only adapters normalizing genuinely present in-memory and cached shop records into the schema consumed by `runMonthEndReview()`
- `month-end-review.js` The multi-currency month-end review, reconciliation against manual shop reports, publisher-only access guard, and operational metrics tracker
- `planner.js` What the assistant can look up about the shop, area by area, and the stock forecast
- `plans.js` Planning a bigger job from the chat: asks the website to work it out, puts this app's parts in Approvals, and keeps the card in the chat true to what became of each part
- `practice-result.js` What a practice needs to count as passed, and how its results are kept (one record, "practice", in the assistant's journal, so every device of the owner's knows)
- `practice-steps.js` The practice's part about the small steps (steps/*.js): what each area holds in the made-up shop, and what the owner might ask of it
- `practice.js` The assistant's practice: a made-up publisher, what the owner might type, and what should come of it
- `practising.js` The practice starts only when the owner presses for it: nothing here may ask the AI by itself (the owner's standing instruction, 24 December 2026)
- `press-look.js` What a named button can be about, for lookUpRecords: a newsletter, a postage label, something an author sent in and an order still to be posted
- `press-rules.js` What can't be taken back, each behind its own button: an email that leaves, postage that is paid for or refunded, and something deleted for good
- `press-saves.js` Behind the named buttons (press-rules.js): what they are checked against, and doing the one thing that was pressed
- `proposal-graph.js` How proposals on different screens depend on each other
- `reading.js` What the owner gives the Assistant to read: a pasted message or a spreadsheet, as plain text for the AI
- `reconcile.js` Checking goals against the records, investigations that can be picked up again, coverage gaps, credit-exhausted local fallback, and imported-message trust boundaries
- `record-entries.js` Saves what the assistant's card said happened, once the owner has said yes, and takes it back again
- `record.js` One record for both apps: what was asked, what was looked at, what was prepared and what became of it
- `rules.js` The words the assistant works by
- `shared-desk.js` The morning note, the owner's rules and the record are one for both apps
- `stock-plan.js` How stock will stand on a day and in a place: projections, options compared, packing-list invalidation, dated historical fair replays, and persistent stock discrepancy/shortage cases
- `toolset.js` The tools one question may use, and how each is run
- `ui-primitives.js` The small pieces the assistant's pages share: badges, before-and-after lists, empty pages
- `undo.js` When an expense the agent saved can still be taken back off the books
- `webmcp.js` Experimental browser WebMCP adapter
- `website.js` The website's Assistant and this one leave each other requests (docs/website-link.md › Requests between the Assistants)
- `words.js` How the assistant's note, rules and record read on screen: times, costs and tags
- `work.js` The model may describe jobs

## src/agent/steps/

The small steps the assistant can put behind a button.

- `app-saves.js` The steps with copies and this device (app.js), through the same functions as the buttons on their own pages
- `app.js` Copies of everything, one book put back or emptied, records two devices changed at once, and this device's own switches, for the helper
- `booknet-saves.js` The BookNet steps (booknet.js), through the same functions as the buttons on the BookNet page
- `booknet.js` What bookshops and libraries read about the books: the BookNet file and the details in it, for the helper
- `fair.js` The fair page, for the helper: which books go in the boxes and what they cost at the door, the checklist, and which sheets to print
- `frame.js` What every small step of the helper shares (steps/*.js): the words, and how one is read from what the AI asked
- `index-saves.js` What the small steps are checked against, and doing the one that was pressed
- `index.js` Every small step the helper can put behind a button, by area
- `money-saves.js` The steps with being paid (money.js), through the same functions as the buttons on their own pages
- `money.js` Being paid, for the helper: payment links, what an author owes from a sale they were paid for, holding off on a late payer, books only sold at the table, and what goes to a fair (fair.js)
- `open-call-saves.js` Open Call's steps (open-call.js), through the same functions as its own page
- `open-call.js` Open Call for the helper: the artists of a call for contributors, what they answered and the emails that go to them
- `readers-saves.js` The readers' steps (readers.js), through the same functions as the Customers page
- `readers.js` The readers: who has bought, who is on the mailing list and who asked not to be
- `shipping-saves.js` Shipping's steps (shipping.js), through the same functions as its own page
- `shipping.js` Shipping for the helper: what an order cost to post, who collects it, whether its address is right, and which postage receipt belongs to which order
- `tidy-saves.js` The tidying steps (tidy.js), through the same functions as the buttons in the Tax Centre, on Receipts and on To-do
- `tidy.js` Taxes and tidying, for the helper: the Tax Centre's checks, costs that look missing, what the app noticed about subscriptions, Stripe's fees and the notices that were put away

## src/agent/views/

The assistant's pages and cards, as markup.

- `activity-view.js` The list of what the assistant did, and its filters
- `answer-view.js` One answer as a card: the answer itself on top, what it rests on below, and at most one next step
- `approvals-view.js` The cards that wait for a yes, and the form for a cost
- `entries-view.js` The card for what the owner said happened: one row for each thing to record, read against the records as they are now
- `goals-view.js` The goals list, and the form that adds or changes one
- `home-view.js` What waits on the owner in this app, and what was just logged
- `jobs-view.js` Jobs the assistant keeps open until every step is done
- `month-end-panel.js` The month-end review on the assistant's page
- `note-view.js` The assistant's home: today's note, what waits for a yes, and the owner's rules
- `plan-view.js` A bigger job laid out in the chat: what was found, the parts that wait for a yes, and drafts to send yourself
- `press-view.js` The card for one thing that can't be taken back: what it does, the words that can still be changed, and one button that says exactly what it does
- `record-view.js` The record on screen: the list by day, and one entry from start to end
- `settings-view.js` The assistant's settings page
- `stock-panel.js` The stock plan: how long the copies last, and the print runs being followed

## src/data/

The doors to the cloud, this device and the Google Sheet.

- `cloud.js` The one door to the cloud: signing in, each book's records, the shop-wide settings, receipts, the website, the server
- `device.js` The one door to what is kept on this device
- `sheet-script.js` The one door to the script in the owner's Google Sheet

## src/data/firebase/

The cloud, behind its door (data/cloud.js).

- `backups.js` The daily copy of everything, one record for each day
- `books.js` A book's records: saving them without losing what another device saved, loading, watching and deleting them
- `desk.js` The assistant's own records: its tasks, and the expenses it files together with the note of having done so
- `index.js` Everything the app can ask of the cloud, as Firebase does it. src/firebase.js puts these behind the one door (../cloud.js)
- `moving.js` Moving a book from the first database to the newer one, and comparing the two copies (Website orders > Storage check)
- `receipts.js` Receipt files, and the receipts that arrive by email
- `records.js` How one record is kept in the newer database: as JSON text, in pieces when it is too big for one (lib/stored-chunks.js)
- `reports.js` Saying when something went wrong: live updates that stopped, and the faults a device reports (Settings > Problems)
- `sdk.js` The connection to Firebase, and the only file that loads its code
- `server.js` The app's own server functions, the rows waiting to go to the Google Sheet, and what the server is set up to do
- `settings.js` The shop-wide records: the catalogue, the Tax Centre, and each screen's settings
- `sign-in.js` Who is signed in, and the extra permission to read receipts in Gmail
- `submissions.js` What an author sends the publisher to approve: sales and expenses
- `website.js` The link with the shop's website (docs/website-link.md)
- `which-storage.js` Which of the two cloud databases each book, and the app itself, is kept in: the first one it was built on, or the newer one every book was moved to

## src/lib/

Helpers that know nothing about the app.

- `accent-preview.js` Showing a colour on the pop-up it is being picked in
- `actions.js` Buttons that name an action instead of carrying code
- `activity-feed.js` One chronological answer to "what has actually been happening in the shop?", merged across every book
- `address-suggest.js` Address suggestions: the pure half of the Shipping tab's street-address autocomplete
- `address-verification.js` Address verification — the pure half of the Shipping tab's destination verifier
- `ai-key-check.js` A quiet weekly test of the AI keys
- `ai-switch.js` The owner's off switch for this app's AI (assistant › Settings)
- `app-alert.js` The corner where the app says something happened while nobody was looking
- `app-search.js` One search box: this app's books, and what the app already knows about the shop's website — its books (websiteLink/catalog.books and .linked) and the website orders the app holds — each opening where it lives
- `app-switch.js` The "Website · Inventory" switcher — the rules both apps share
- `artist-settlement.js` One reversible, offline-safe record for both sides of an author's account
- `attention-signals.js` One engine, two screens
- `author-slips.js` Author slips: what each author was paid in a year, across all their books, and which CRA slip it goes on
- `auto-done.js` What the bank check may do by itself: file an everyday cost, or tick off what a payment paid for
- `back-close.js` On an Android phone the back gesture (or button) used to leave the page, or close the installed app, with a pop-up still open and its typing unsaved
- `bank-auto.js` What the bank check does by itself, put together: every open line judged against the owner's rules (auto-done.js), the short code each decision is remembered by, and how often it was right
- `bank-brain.js` The bank check's "brain": a guess on every charge, how sure it is, and why
- `bank-combine.js` Matching the way QuickBooks' newer matcher does, past one charge = one receipt
- `bank-day.js` A date as the bank screens say it: "Dec 18", with the year only when it isn't this one
- `bank-deposit-hints.js` What a deposit most likely is, when no sale or invoice matches it
- `bank-deposits.js` Pure Money-In / Deposits matching and classification helpers for Bank Check
- `bank-enterprise-view.js` Pure, DOM-free HTML renderers for Enterprise Bank Check screens: Account cards, search/filter/sort toolbar, sticky bulk bar, Money-In deposits, sortable All Register table, Statement-Cycle Reconciliation workspace, Multi-Condition Priority…
- `bank-export.js` Pure formula-safe CSV and printable Reconciliation Report formatters for Bank Check
- `bank-found-receipts.js` Which emailed receipt, already read by the Gmail finder, looks like the one a cost is missing
- `bank-health.js` Whether a linked bank needs the publisher
- `bank-ledger.js` Keeping the Bank check honest against the whole ledger
- `bank-link-client.js` Talking to the Sheet script's bank link (Plaid)
- `bank-match.js` Matching bank and card lines to the receipts already filed
- `bank-month-view.js` The month on the bank check, drawn: the four steps, what the app is sure of, what only the owner knows, the receipts that are missing and the statements to check
- `bank-month.js` One month of the bank check, in the order it gets closed: say yes to what the app is sure of, answer what only the owner knows, find the receipts that are missing, then check the statement
- `bank-names.js` Banks print shops in capitals with store numbers, phone numbers and a province tacked on ("ADOBE *CREATIVE CLOUD 800-833-6687 ON")
- `bank-payouts.js` Which recorded sales a deposit is made of
- `bank-reconcile.js` Enterprise Statement-Cycle Reconciliation, Account Summary, Period Lock, Discrepancy Diagnostics, and Audit Trail (pure, integer-cent math)
- `bank-recurring.js` Bank charges and recurring subscriptions
- `bank-rules.js` Enterprise priority bank rules engine (pure, dependency-free)
- `bank-sort.js` Sorting bank charges the way bookkeeping apps do
- `bank-store.js` Bank check cloud copy, kept in pieces
- `bank-stripe-payouts.js` What Stripe itself says is inside a payout, so a deposit doesn't have to be worked out from amounts
- `bank-watch.js` Asking, twice a day, whether a linked bank needs the publisher
- `barcode-scan.js` Book barcodes: the camera scanner built into Android Chrome (BarcodeDetector, free, no download), and the matching of a scanned or typed code to a book
- `batch-shipping.js` Buying labels for several orders at once, without buying a wrong one
- `bigcartel-ledger-gap.js` Catching website orders that never reached the ledger
- `bigcartel-tracking.js` Tracking numbers typed into Big Cartel ("Mark as shipped")
- `book-size.js` How close a book is to the most the cloud can save for it
- `breakeven.js` When a book has earned back what it cost to make, and the profit tiers that move with that cost
- `busy-button.js` A button that is busy, and the running log under a long job
- `calendar-day.js` The calendar-day arithmetic shared by the order follow-up and parcel-watch cards
- `campaign-footer.js` Opt-out footer for campaign emails
- `card-animations.js` Play the cards' entrance again when the page changes, without making the browser lay the page out
- `cashflow.js` Pure cash-flow aggregation helpers for the Tax Center
- `category-fit.js` Whether the words in an expense's description support the category it is filed under — judged only against the business's OWN past filing habits, never a category vocabulary this file invented
- `cents.js` Money arithmetic in whole cents
- `channel-colors.js` Each sales channel's colour and name, the same on every chart and list
- `channel-mix.js` "Sales by channel" — the dashboard's answer to "where is the money actually coming from?"
- `claude-chat.js` Claude, through the shop's website
- `client-errors.js` What went wrong on a device, kept where the publisher can read it later
- `clipboard.js` The old way of copying text: a hidden textarea and the legacy copy command
- `cloud-api.js` Unified client transport for Firebase Cloud Functions v2, per-feature rollback routing (`settings/backendRoutes`), idempotency keys, and the offline-safe Firestore `sheetsOutbox` helper
- `cloud-costs.js` Settings › Cloud costs: what the screen shows, from the summary the website writes each morning (websiteLink/cloudCosts, "Cloud costs" in docs/website-link.md)
- `color.js` Pure colour helpers for a book's accent colour: tints, and text or fills that stay readable on the app's surfaces
- `consignment-fx.js` Consignment sales and payments in a currency other than the book's
- `consignment-ledger-filter.js` Pure narrowing of the consignment ledger
- `consignment.js` Pure helpers that keep a consignment sale cross-referenced across the three places it surfaces: the ledger Sale row (canonical), its History mirror (s.hist with consignmentLink), and the invoice that bills it
- `countries.js` Country resolution — the single place that turns whatever a country was written as into an ISO 3166-1 alpha-2 code
- `csv.js` CSV assembly (and, at the bottom, parsing)
- `currency-menu.js` The menu of currencies for a bookshop's sale or payment
- `currency-migration.js` Restating a book's money into a different currency
- `customer-segment.js` Plain-language description of the buyer filters
- `dates.js` How the app shows a date to a person
- `day-index.js` Finding the rows near a day without reading all of them
- `deductibility.js` How much of a category's spend the CRA lets the business deduct
- `deduction-gaps.js` Costs the business almost certainly had, and has no record of
- `delivery-watch.js` Following a parcel after the label is bought
- `device-copy.js` How old the copy is that the app shows while it starts
- `device-notify.js` Notifications on the device itself — the phone's or computer's own pop-ups, for news that arrives while nobody is looking at the app
- `device-space.js` Room for the app on this device
- `dom.js` The one short way to reach an element by its id
- `download.js` Browser file downloads
- `draw.js` Drawing markup on the page without rebuilding what has not changed
- `dropzone.js` The receipt drop zones (the project-ledger expense form, the Tax Centre's Log Business Expense form and the batch expense importer) all light up the same way while a file is dragged over them: the `.drag` class on the zone
- `earnings.js` Pure artist-earnings / profit-sharing math
- `expense-categories.js` Canonical tax-category naming for the expense ledger
- `expense-receipts.js` The receipts already on a logged expense: naming them, removing one, and an artist's request to add more
- `expense-rules.js` Sorting rules: the owner's own "anything from Canva is Software" list
- `expense-totals.js` Pure totals for the expense ledger's footer
- `external-scripts.js` The exact file each address must hold (Subresource Integrity)
- `fair-mode.js` Fair Mode: the phone register used at a stall
- `fair-plan-store.js` Keeps the fair plans on this device and, for the publisher, on every other one
- `fair-plan.js` A fair, planned: which books go in the boxes, what they cost at the door, what else has to come along, and what should come home again
- `fair-presets.js` Shared plumbing for "fair presets" — named snapshots of a printable sheet's setup, kept in localStorage. ./qr-presets.js and ./sales-tracker-presets.js each own their sheet-specific fields; everything about naming, storing, sorting and…
- `folio-icons.js` Folio round three: emoji used as decoration (the 📒 on "Ledger", the 🧾 in a drop zone, the 🖨 on a History tile) become the same thin line icons as the menu
- `fx-sources.js` Where exchange rates come from, and how each service's answer is read
- `gas-auth.js` The Apps Script web app no longer answers anonymous callers: every request except the plain health check carries the signed-in user's Firebase ID token (GET: ?idToken=..., POST: a top-level "idToken" field in the JSON body)
- `gemini-chat.js` Multi-turn Gemini with function calling — the transport behind the Intelligence panel
- `gemini-models.js` Which Gemini models the receipt scanner is allowed to use, and in what order
- `gemini-quota.js` Shared Gemini account state — the parts of talking to Google that belong to the KEY, not to any one caller
- `gst-return.js` The GST/HST return: what was sold, the tax collected on it and the tax paid on costs, for one filing period
- `guarded-screen.js` Runs one screen-drawing step so that, if it throws, the person hears about it once and the steps after it still run (see screen-guard.js)
- `hand-label.js` The label printed for a parcel posted by hand (stamp or counter postage)
- `help-guide.js` Help tab rules shared by the Help page, the menu and the tests: who can open which tab, and how a search query is matched against a question
- `html.js` Canonical HTML-escaping helper
- `import-batch.js` Spreadsheet import (features/sales-import.js): reading each row's date without guessing quietly, and telling one import's rows apart so the whole import can be undone in one step
- `import-columns.js` Reading one spreadsheet row of an order-history import: which column is the order number, the date, the quantity and the price, whatever the export called them, and what number a formatted cell really holds
- `income-tax.js` The income tax return: a year's sales, cost of books and expenses, placed on the CRA's own lines
- `integration-health.js` Saying when something that runs on its own has stopped working
- `integration-watch.js` Reporting on a check that runs by itself
- `intel-bulk.js` One change to many books at once, shown before it is made
- `intel-history.js` How much of an Intelligence conversation is carried into the next question
- `intel-write-registry.js` What the Intelligence panel is allowed to change, and what counts as a valid value for each field
- `inventory-adjustment.js` Stock given away or thrown out, and what it means for the tax return
- `inventory.js` Pure inventory math — no DOM, no Firestore — so on-hand reconciliation can be imported anywhere and unit-tested in isolation
- `invoice-actions.js` What the assistant does with invoices, as plain rules over one book's records: which shop sales have not been billed, the line a sale becomes on an invoice, and how "Undo" puts a payment back
- `invoice-payments.js` Deciding whether a Stripe charge settles a consignment invoice
- `invoices.js` An invoice bills a STORE, not a book — one invoice can list copies of several titles (see the "Un Fantastico Altrove + The Hound" case)
- `lazy-feature.js` Load a screen's module the first time it's needed instead of in the first download
- `lazy-screen-names.js` The names the page reaches on screens that load on demand (see ./lazy-feature.js and ./opencall-handlers.js for the first one)
- `ledger-checks.js` Mistakes in costs that ARE in the books: the same cost entered twice, an amount with a slipped decimal, a date in the wrong year, a shop billed in the wrong currency, and costs left as "Other" that the owner's own habits say belong…
- `letter-tile.js` A name's first letter on a pastel tile
- `letterhead.js` The letterhead: what it prints, cleaned of anything unsafe
- `link-details.js` Book details that differ between the shop's website and this app
- `local-pickup.js` Orders a customer collects in person never get a shipping label, so without help they sit on "Needs link" in the shipping ledger forever
- `manual-website-order.js` Recovering a website order that never made it into the app
- `markdown.js` The small markdown dialect used in Open Call and campaign email templates: **bold**, *italic*, [label](url) links, line breaks, plus the <mark>/<span> colour tags the template toolbar inserts
- `market-card-check.js` Do the register's card sales and the card reader agree?
- `market-day.js` The morning after a day of selling in person
- `memo-text.js` Remembering what a piece of text worked out to
- `merge-state.js` Three-way merge for a book's synced state
- `modal.js` Pop-ups: dialog open/close, focus management, the styled confirm/prompt replacements, and inline form validation
- `money-search.js` Money records for the one search box (src/features/app-search.js): business expenses, book expenses, invoices and sales, found by what they say (shop, description, reference, invoice number, customer) or by an amount typed as "23.50" or…
- `money-totals.js` The one place each repeated money total is worked out, so every screen that shows it shows the same number
- `money-trail.js` The money pages (Stripe payments, Expenses, Receipts › Bank check, the Tax Centre ledger, History) copy records between each other: a card payment becomes a sale, a bank charge answered Business becomes an expense, the year's Stripe fees…
- `money.js` Pure helpers for currency formatting and payment math
- `month-close.js` Closing a finished month by itself: when only a statement's closing balance is left, that number is checked against the lines, and a match closes the month
- `more-icons.js` The More page's tiles: which line icon each destination gets
- `motion.js` Motion layer for the Lyrical design system
- `notification-log.js` Every notification the app has raised, kept so it can be read again
- `old-copy-cache.js` A device-local copy of each book's old-storage (Realtime Database) record, so the Website orders card's Storage check doesn't download every book's whole history from the old storage on every start
- `old-storage.js` What is left in the old storage (the Realtime Database) besides the books' own records: shared settings, older backups and entries authors sent in
- `onix.js` The BookNet file: ONIX 3.0, the book trade's format for telling shops and libraries what is for sale (BookNet Canada's BiblioShare reads it)
- `opencall-handlers.js` Every function src/features/opencall.js exports
- `opencall.js` Open-call pipeline — pure helpers (no DOM, no Firebase) so they can be unit-tested in isolation
- `openrouter-chat.js` The Intelligence panel's second opinion — OpenRouter, used when Google will not answer
- `order-followups.js` Two things worth hearing about a website order after it is recorded
- `order-history-search.js` Find one order in a book's whole history
- `order-parcel-prefill.js` Turning an online order into a ready-to-quote parcel
- `order-watch.js` Noticing a sale on your own, and saying so
- `pay-link-letter.js` "Please add the link I should pay you back through": plain steps, and a link that drops the author straight on the box
- `payment-reminders.js` An invoice goes out and then goes quiet
- `pdf-links.js` The invoice PDF is a picture
- `pdf-to-parts.js` Converts inline PDF receipt parts into extracted text + JPEG page images for non-Gemini Vertex Model Garden models (e.g
- `permission-denied.js` Did the database refuse this because of who is signed in?
- `phone-books.js` The phone's All Books screen: a masthead, one strip of figures (revenue, sold, owed), one bar of where the catalogue sells, then the books ranked in one sheet
- `phone-layout.js` Presentation adapters only: retain the original cells, amounts and handlers
- `phone-workspace.js` Where each page was scrolled to on a phone, so going back lands in the same place
- `plural.js` The one-or-many word picker shared by the app's count sentences ("1 order needs you" / "3 orders need you")
- `pos-stock.js` Pure stock-awareness for the POS register — no DOM, no Firestore, no writes
- `postage-facts.js` What a postage record and a book's weight say: the courier, the tracking number and the parcel's weight
- `postage-intake.js` Where a label bought anywhere else becomes one record
- `postage-matching.js` Matching a paid postage receipt to the website order it shipped
- `print-look.js` The one look for the pages this app prints for the owner: stock value, bank check report, register receipt
- `print-sheet-layout.js` Page-space maths for the two fair printouts (tally sheet + payment QR sheet)
- `problem-report.js` Settings › Problems this week
- `production-cost.js` Adding up what a book cost to make from the expenses already recorded: which ones count, and what they come to in the book's own currency
- `publisher-intel-tools.js` The read API the Intelligence panel hands to the model
- `qr-presets.js` Pure helpers for "fair presets" — named snapshots of the printable payment-QR sheet setup (layout, base currency, which price columns, which books, and the per-book price overrides)
- `qrcode.js` Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, UTF-8, versions 1–40)
- `quick-log.js` Quick log: turning a sentence ("log a gratuity for the Hound", "sold two Altrove at the fair for 25 each", "spent 18 dollars on postage") into entries for the publisher to check before anything is saved
- `receipt-cache.js` On-device receipt cache — the copy that survives the folder moving
- `receipt-dismissals.js` Emails the owner said are not receipts, remembered on this device
- `receipt-drafts.js` The other place a background process reads someone else's numbers off a document it didn't ask to see: an emailed receipt Gemini could not fully price
- `receipt-finder-client.js` Gmail reading + the receipt-AI call, kept free of DOM so both can be tested directly
- `receipt-finder-outbox.js` Filing found receipts one at a time, so one that fails does not hold up the rest
- `receipt-finder-store.js` Found receipts kept on this device until they are filed
- `receipt-finder.js` Pure receipt discovery and review rules
- `receipt-gst.js` The GST or HST on a receipt: the part of its tax a registered business gets back
- `receipt-links.js` Opening a receipt that is already filed
- `receipt-match.js` Matching a loose receipt file to the expense it belongs to
- `receipt-naming.js` Receipt filenames and folders — what a receipt is called once it is filed
- `receipt-picks.js` The receipts picked on the expense form before it is logged
- `receipt-ready.js` Which receipts the inbox sweep found are complete enough to file in one tap
- `receipt-scan-checks.js` What the receipt reader's answer is checked against before the owner logs it
- `receipt-signals.js` Extra evidence about a found receipt, beyond what the AI read: order details a store embeds in its email, a link that is the only copy of the receipt, sender lists, sums that must add up, the CRA's record rules, and spot checks
- `receipt-storage.js` Receipt storage references — where a receipt's bytes actually live, and how to reason about the ones that aren't home yet
- `recurring.js` The schedule maths behind Tax Centre → Recurring Subscriptions
- `redraw-in-place.js` Redrawing a panel without losing the place of whoever is using it
- `restored-sale.js` A sale read back from the Google Sheet, with what the Sheet can't hold
- `review-queue.js` Everything the app has found on its own that still needs a person to look
- `sale-codes.js` Short codes for books, and reading a card-reader description
- `sale-fx.js` The exchange rate a past sale (or payout) is reported at
- `sales-tracker-presets.js` Pure helpers for "fair presets" on the printable sales-tracker sheet — a named snapshot of the tally sheet setup (layout, currency, which titles, how many copies of each are packed for the trip, and any one-off titles that aren't in the…
- `screen-guard.js` Keep one broken screen from taking the rest of the app down with it
- `script-reply.js` The Google Sheet script answers in JSON, but when its deployment is wrong (access not set to "Anyone", an old link, Google's own error page) it sends back an HTML page
- `settle-up-view.js` The "Settle up" panel: one screen for when the author owes the publisher (cut of copies they sold and kept the cash for, other debts) at the same time as the publisher owes the author (unpaid earnings)
- `sheet-rows.js` The Google Sheet rows for a book's money going out: its expenses and its payments to the artist
- `sheet-sync.js` How a Google Sheets write describes itself, and what order the rows belong in
- `sheets-url.js` The publisher's saved Google Apps Script web-app URL, used as the CORS proxy for Canada Post and Zonos calls on the static GitHub Pages deploy
- `ship-queue.js` The shipping queue: which orders in the "Ship to" picker are already sent, and which one to load next once a label is bought
- `shipping-email.js` Finding the labels a carrier emailed about
- `shipping-price-check.js` Is shipping paying for itself — per label, and per destination?
- `shipping-readiness.js` Answers one question before any money moves: is this account set up to buy a REAL Canada Post label, and will the label that comes out be usable?
- `shipping-reconciliation.js` Matching a postage cost to the order it was for
- `shipping-row.js` The Google Sheet row for postage a customer paid
- `shop-topup.js` The next box for each shop that is running out: which books, and how many
- `startup-timing.js` How long the app took to reach the owner's numbers
- `sticky-header.js` Sticky-offset publisher for the Lyrical design system
- `stock-count.js` The year-end stock count: how many copies there were on a past day, what they cost to make, and the record kept for the tax return
- `storage-mode.js` Which storage a book's records live in
- `store-reversals.js` Website orders the store refunded or cancelled after they were recorded
- `stored-chunks.js` Saving a text bigger than one cloud record can hold
- `stripe-book-picks.js` The book the publisher picked for a kind of Stripe payment, remembered so the next payment like it lands in "Ready" with that book already filled in
- `stripe-dismissals.js` Which Stripe payments the publisher set aside as "not an inventory sale", shared by every device she uses
- `stripe-fee-schedule.js` When to go and ask Stripe what its fees came to
- `stripe-fees-report.js` The Stripe fees report, worked out: what Stripe took from the year's sales, month by month, how that compares with the year before, and whether the ledger already holds the same figure
- `stripe-payment-link.js` The two Stripe calls behind every Payment Link the app mints: a Price (with inline product_data, so Stripe creates the product on the fly), then the Payment Link that sells one of it
- `stripe-sale-autorecord.js` Card payments that can become sales without anyone pressing Record
- `stripe-sale-defaults.js` Defaults shared by the worklist, grouped recording, and the Stripe sweep
- `stripe-sale-fee.js` The Stripe fee on each card sale, kept on the sale itself
- `submissions.js` Read an artist's pending sales and expenses safely
- `subscription-monitor.js` Pure live monitoring engine for Tax Centre → Recurring Subscriptions
- `subscription-receipts.js` Receipts for costs a subscription already puts in the books
- `subscription-suggestions.js` Subscription intelligence: suggests price updates, pauses/stops, zombie-charge resumes, schedule adjustments, and untracked recurring bills from Bank Check statements, bank-linked ledger rows, and email receipts
- `subscription-watch.js` Live background monitoring for Tax Centre → Recurring Subscriptions
- `sync-conflicts.js` Edits made on two devices at once — keeping the version the merge set aside
- `sync-queue-overflow.js` Where the offline sales queue goes when localStorage is full
- `sync-queue-store.js` Safe load/persist for the offline sales queue
- `sync-status.js` Presentation model for the offline / not-yet-uploaded chip
- `tax-center-preview.js` While the app opens, the Tax Centre on screen is this device's saved copy (app/startup-preview.js), and saving it is refused until the cloud copy is in (data/firebase/settings.js saveSettings)
- `tax-dates.js` The dates for a year's taxes: only the ones that apply, when each is worth a reminder, and what counts as done
- `tax-pack.js` The tax pack: every number a year's returns need, gathered into one folder, and the list of what is still missing
- `test-book.js` The one rule for "is this the sandbox test book?"
- `test-profile.js` The Test Profile: a whole second copy of the app that cannot touch the real one
- `theme.js` Appearance preference: storage, resolution, and application
- `time-limit.js` A time limit for one piece of network work that would otherwise be allowed to hang for ever
- `toast.js` The passing message at the foot of the screen
- `today-summary.js` What was sold today across every book, whichever way it was sold: the register, Manual entry, the website, a consignment shop
- `todo-html.js` The to-do list's rows and cards as HTML: its "fix this" buttons, the cards on the landing page, and one line of activity
- `tracking-audit.js` Checking that the tracking numbers on shipped orders are real
- `unread-settings.js` Folding this device's copy of a settings list into the cloud copy, for a list whose cloud copy couldn't be read when the app opened
- `update-check.js` Asking for a new version of the app while it stays open
- `vertex-chat.js` Google Cloud Model Garden (Vertex AI) client transport
- `watch-schedule.js` The one place that decides when something running by itself should run
- `website-invoice.js` The invoice a bookshop's website order turns into, as pure rules
- `website-link.js` The website ↔ inventory app link, as pure rules
- `website-todo.js` One to-do list across both apps, and books offered from the website
- `whats-new.js` "What's new" — turns the repository's commit history into notes a shop owner can read
- `zip.js` A minimal ZIP writer — enough to hand someone a folder of receipts
- `zonos.js` Zonos Cross-Border Landed Cost, Duty & Tax Engine

## src/lib/carriers/

The shipping companies.

- `canadapost-endpoints.js` Canada Post API endpoint registry
- `canadapost-errors.js` Reading what Canada Post said went wrong — once, in one place
- `canadapost-shipment-diagnosis.js` Turning a refused shipment into something the shop owner can act on
- `canadapost-shipment.js` Canada Post Shipping API 8.0.0 — reading what Create Shipment gives back
- `canadapost-throttle.js` Canada Post call pacing — one place, and one queue per product
- `canadapost.js` Canada Post Direct REST API & Rating Client
- `chitchats-endpoints.js` Documented v1 resources only; never send account tokens to arbitrary URLs
- `chitchats-state.js` Durable per-account recovery records contain no API tokens or signed labels
- `chitchats.js` Chit Chats: prices, labels, refunds and the cost each label adds
- `label-archive.js` Keeping every label the publisher has bought, not just the last one
- `label-cache.js` IndexedDB storage for downloaded Canada Post shipping label PDF artifacts
- `label-duplicate-guard.js` Noticing that an order already has a label before buying it another
- `label-refunds.js` Getting money back for a shipping label that was never used
- `quote-disclosure.js` Pure disclosure metadata for shipping quote requests that create temporary records inside a carrier's account before any label is purchased
- `shippo-invoices.js` Shippo invoices and refunds — the money side of shipping
- `shippo-recovery.js` Pure recovery & duplicate-prevention helpers for interrupted Shippo label purchases
- `shippo-rules.js` Shippo's own integration rules, kept in one place so every caller follows them
- `shippo-watch.js` Noticing a label that was bought somewhere else
