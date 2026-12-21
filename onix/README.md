# Lyricalmyrical Books — Free DIY ONIX 3.1 / 3.0 Pipeline

Everything here is **$0** — no paid metadata SaaS, no Pubnet fees, no ERP required.

It generates **official EDItEUR Issue 75 XSD-validated** ONIX **3.1** and **3.0** XML feeds directly from an Excel/Google Sheets–friendly `catalog.csv`, plus a ready-to-send wholesale info sheet for indie bookstores (including Canadian **BookManager** shops).

## Files

| File | Purpose |
| :--- | :--- |
| [catalog.csv](catalog.csv) | Master catalog spreadsheet — pre-filled with all 9 titles from `lyricalmyricalbooks.com` (real ISBNs, descriptions, authors, prices, stock status, cover URLs). |
| [publisher.json](publisher.json) | Publisher defaults (name, email, Toronto/CA, returns policy, optional wholesale discount %, SAN/GLN). |
| [onix_tool.py](onix_tool.py) | Generator, data-quality auditor, EDItEUR XSD validator, and wholesale sheet builder. |
| [build_and_validate.bat](build_and_validate.bat) | One-click Windows script that builds + validates `out/lyricalmyrical_onix_3.1.xml`, `out/lyricalmyrical_onix_3.0.xml`, and `out/wholesale_sheet.md`. |
| `schemas/` | Official EDItEUR ONIX **3.1** and **3.0** classic + **strict XSD 1.1** schemas and Issue 75 codelists (downloaded directly from `editeur.org`). |
| `../public/onix/covers/` | Clean, ISBN-named JPEG cover images (`{ISBN}.jpg`, `D502`) served via GitHub Pages at `https://lyricalmyricalbooks.github.io/lyrical-inventory/onix/covers/{ISBN}.jpg` once merged to `main`. |
| `tests/test_onix_tool.py` | Automated tests verifying ISBN check digits, classic + strict XSD 1.1 conformance (3.1 & 3.0), best-practice elements, status mapping, and error handling. |

## One-Time Local Python Setup

To enable local classic XSD (`lxml`), strict XSD 1.1 (`xmlschema`), and cover conversion (`Pillow`) in this folder:

```powershell
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
```

## Quick Start

1. Open **`catalog.csv`** in Excel, Google Sheets, or LibreOffice Calc (keep UTF-8 encoding when saving) and fill in the missing specs flagged below.
2. Double-click **`build_and_validate.bat`** — or run from PowerShell:
   ```powershell
   .\.venv\Scripts\python.exe onix_tool.py build --release 3.1
   .\.venv\Scripts\python.exe onix_tool.py build --release 3.0
   .\.venv\Scripts\python.exe onix_tool.py po-sheet
   ```
3. To fail on warnings too (before sending to a major aggregator):
   ```powershell
   .\.venv\Scripts\python.exe onix_tool.py build --release 3.1 --strict
   ```
4. When actually sending a new feed revision, increment `<MessageNumber>` automatically:
   ```powershell
   .\.venv\Scripts\python.exe onix_tool.py build --release 3.1 --bump-message-number
   ```
5. Validate *any* ONIX XML file against the official EDItEUR Issue 75 XSD:
   ```powershell
   .\.venv\Scripts\python.exe onix_tool.py validate out\lyricalmyrical_onix_3.1.xml --release 3.1
   ```

## TODO Checklist (What Still Needs Your Real Specs)

No ISBNs, dimensions, weights, or dates were invented. Before sending your first live trade feed, fill these in:

- [ ] **Page counts (`pages`):** Add for *Archaeology of Presence*, *Sistema_non_autorizzato*, and *Lyricalmyrical Collections #1*.
- [ ] **Trim size (`height_mm`, `width_mm`):** Add for *Lyricalmyrical Collections #1*.
- [ ] **Optional physical specs (`thickness_mm`, `weight_gr`):** Needed by bookstores and distributors for shelving/shipping estimates (`onix_tool.py` automatically emits dual `mm`/`in` and `gr`/`oz` measures).
- [ ] **Exact publication dates (`publication_date`):** Upgrade remaining year-only values (*Content Unaware*, *Cream Show*) to `YYYYMMDD` (or `YYYYMM`).
- [ ] **Sold-out editions (`publishing_status` / `product_availability`):** *Content Unaware*, *Cream Show*, and *Oltre il Tempo* are currently set to `07` (Out of print) / `51` (Not available, publisher indicates OP). If you plan to reprint any of them, switch to `04` / `31` (Temporarily out of stock).
- [ ] **`INJURED? Zine` ISBN:** Currently skipped (`include_in_feed = false`). Request a **free Canadian ISBN** from Library and Archives Canada (CISS), paste it into `isbn13`, and flip `include_in_feed` to `true`.
- [ ] **Cover images:** All 8 live covers are already saved as RGB JPEGs in `../public/onix/covers/{ISBN}.jpg` and linked in `catalog.csv` at `https://lyricalmyricalbooks.github.io/lyrical-inventory/onix/covers/{ISBN}.jpg` (live once merged to `main`).
- [ ] **Confirm `BISAC` & `Thema` subject codes:** Starter photography codes (`PHO016000`, `PHO023000`, `PHO000000`, `AJ`, `AJC`, `AJF`) and place qualifiers (`1DST`, `1K`, `1KBB-US-NV`, emitted under scheme `94`) are pre-filled — verify each matches the exact book before submission.
- [ ] **Wholesale discount (`default_wholesale_discount_pct` in `publisher.json`):** Add your standard trade discount (often 40% for indie bookstores) if you want it included in `<Price>` and `out/wholesale_sheet.md`.
- [ ] **USD / EUR prices (`price_usd`, `price_eur`):** Optional — when filled in, the script automatically scopes `CAD` to `CA` (and rest of world), `USD` to `US PR VI`, and `EUR` to Eurozone countries. (Note: update the Eurozone list in `onix_tool.py` if adding new Eurozone members like Bulgaria.)

## Free Distribution & Ordering Checklist

1. **ISBNs (Free in Canada):** Manage your `978-1-0691011` publisher prefix on **Library and Archives Canada (CISS)**. Remember Legal Deposit requirements for new published works.
2. **Canada — BookNet Canada (`BiblioShare` / `CataList`):**
   - Ask BookNet Canada about direct publisher ONIX upload to **BiblioShare** via SFTP (free feed submission for compliant ONIX 3 files, or $50/yr Webform if you ever prefer a browser UI).
   - Once ingested, your metadata becomes visible to Canadian indie bookstores (including **BookManager** shops) and libraries.
3. **US & International Metadata:**
   - Submit the same validated ONIX file (`3.1` or `3.0` depending on what the recipient requests) to **Bowker** (*Books in Print*, US) and **Nielsen BookData** (UK/international).
   - When selling/distributing physical books into **Italy / EU**, double-check bilingual `eng;ita` tags, `Thema` codes, **EU GPSR** contact details, and **EUDR** attributes for print if an EU distributor requests them.
4. **Bookstore Orders (Free — No Pubnet/EDI Needed Yet):**
   - Send **`out/wholesale_sheet.md`** (or paste it onto a Wholesale page on `lyricalmyricalbooks.com`).
   - BookManager stores and indie art bookshops can pull your ISBN data and email manual POs to `lyricalmyricalbooks@gmail.com`. You ship the books and put a PDF/paper invoice in the box.
   - Revisit **Pubnet (`X12` EDI)** + a Bowker **SAN** (~$150 USD) or a small-press distributor only when order volume justifies it.

## Updating EDItEUR Schemas

EDItEUR updates codelists several times a year (this folder uses **Issue 75**). To update later, download the latest `ONIX_BookProduct_3.1_XSDs+codes_Issue_*.zip` (and `3.0`) from `https://www.editeur.org/93/Release-3.0-and-3.1-Downloads/` and update `SCHEMA_PATHS` in `onix_tool.py`.
