# Firebase Cloud Functions v2 Cutover & One-Time Setup Guide

All **Firebase Cloud Functions v2** endpoints, the unified 15-minute `tick` scheduler, the Firestore `sheetsOutbox`, the Workspace Add-on HTTP endpoint, and the lazy-loaded **Settings › Cloud services** screen are live in the codebase behind instant per-feature rollback switches (`settings/backendRoutes`).

Every feature safely defaults to the legacy Apps Script until you finish the one-time setup below and flip its toggle in **Settings › Cloud services**. Your Lyricalmyrical website link (`websiteOrders`, `websiteStockFeed`, `websiteLink`, `cloudCosts`, `stockroomClaude`) is **100% untouched**.

---

## Already Done Automatically
- Firestore **Delete Protection** enabled on `lyricalmyrical-37c46 (default)`.
- Firestore **7-day Point-in-Time Recovery** enabled.
- Firestore **Daily Backup Schedule (14-day retention)** created.
- `functions/` upgraded to **Node.js 24**, **`firebase-functions` 7.4.1**, **`firebase-admin` 14.7.0**, **`vitest` 5.1.2**, region **`us-central1`** (matches `nam5` database).
- `firestore.indexes.json` created for `sheetsOutbox` + 48h TTL auto-cleanup on `idempotencyKeys`.
- `scripts/sync-functions-shared.mjs` keeps pure shared JS modules in sync with `functions/src/shared/`.

---

## One-Time Setup Commands

### 1. Enable Required Google Cloud APIs
In Google Cloud Console for project `lyricalmyrical-37c46`, enable:
- Cloud Functions API (`cloudfunctions.googleapis.com`)
- Cloud Run API (`run.googleapis.com`)
- Cloud Build API (`cloudbuild.googleapis.com`)
- Artifact Registry API (`artifactregistry.googleapis.com`)
- Cloud Scheduler API (`cloudscheduler.googleapis.com`)
- Secret Manager API (`secretmanager.googleapis.com`)
- Gmail API (`gmail.googleapis.com`)
- Google Sheets API (`sheets.googleapis.com`)

### 2. Optional (Recommended): Dedicated Least-Privilege Service Account
Instead of the default Compute Engine Editor account, create `inventory-functions@lyricalmyrical-37c46.iam.gserviceaccount.com` with:
- `roles/datastore.user`
- `roles/logging.logWriter`
- `roles/storage.objectAdmin` (for large receipt imports under `receipts/email-imports/`)
- Grant your deploying account `roles/iam.serviceAccountUser` on it. (This dedicated account is set as the default in `setGlobalOptions` in `functions/src/index.js`.)

### 3. Store Secrets in Secret Manager
Run once (never committed, never in browser code):
```bash
firebase functions:secrets:set GEMINI_API_KEY
firebase functions:secrets:set OPENROUTER_API_KEY
firebase functions:secrets:set PLAID_CLIENT_ID
firebase functions:secrets:set PLAID_SECRET
# firebase functions:secrets:set MAIL_API_KEY  # Transactional provider only
firebase functions:secrets:set GOOGLE_OAUTH_CLIENT_ID
firebase functions:secrets:set GOOGLE_OAUTH_CLIENT_SECRET
firebase functions:secrets:set TOKEN_ENCRYPTION_KEY   # random 32+ char string
```
Gmail OAuth is the default mail route and does not require MAIL_API_KEY. For a transactional provider, create MAIL_API_KEY, configure the provider and from address, and set USE_TRANSACTIONAL_MAIL=true in functions/.env before deploying.

*(After rotating any secret later, run `firebase functions:secrets:prune` so old versions are destroyed and stop counting toward the 6-version billing-account free tier.)*

### 4. Configure Google OAuth Consent Screen
1. Google Cloud Console › **APIs & Services › OAuth consent screen**.
2. Set Publishing Status to **In Production** (you do NOT need public verification for single-owner use — this prevents Google from expiring your refresh token every 7 days).
3. Create an OAuth 2.0 Web Client with authorized redirect URI:
   `https://us-central1-lyricalmyrical-37c46.cloudfunctions.net/googleAuth/callback`

### 5. Deploy Rules, Indexes, and Cloud Functions + Set Artifact Cleanup Policy
```bash
firebase deploy --only firestore:rules,firestore:indexes,functions
firebase functions:artifacts:setpolicy --location=us-central1 --days=1 --project=lyricalmyrical-37c46
```
If any Gen2 HTTP/callable function fails initial provisioning and succeeds on retry, verify Cloud Run invoker IAM includes `allUsers` (otherwise browser calls fail with HTTP 403):
```bash
gcloud run services get-iam-policy <service-name> --region=us-central1 --project=lyricalmyrical-37c46
```

### 6. Activate in **Settings › Cloud services**
1. Click **Connect Google** (sign in as `lyricalmyricalbooks@gmail.com`).
2. Share your Google Sheet as **Editor** with the **Active runtime service account email** shown on the screen (`inventory-functions@lyricalmyrical-37c46.iam.gserviceaccount.com`), paste your Sheet URL, and click **Save & verify Sheet**.
3. Copy `PLAID_ITEMS` from Apps Script › Project Settings › Script Properties once and paste it into **Move existing bank connections** (preserves all `itemId`s & cursors — zero duplicate lines).
4. Save your non-secret Cloud settings (AI models, Plaid environment, mail provider).
5. Flip each feature switch from **Legacy Script** to **Firebase Cloud** one at a time and smoke-test.

### 7. Optional: Final Cleanup (1–2 Weeks After Everything Is Green)
Once zero requests hit `script.google.com` across all devices:
- If you still use the Gmail sidebar add-on, point Google Workspace Marketplace SDK › HTTP Deployments at `https://us-central1-lyricalmyrical-37c46.cloudfunctions.net/gmailAddon`.
- Archive the Apps Script deployments and remove `apps-script/`, `public/gas-code.txt`, `src/lib/gas-auth.js`, and `backend/server.js` (updating its 3 tests: `dashboard-stats`, `normalize-book`, `server-cors`).
