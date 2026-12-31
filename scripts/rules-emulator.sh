#!/usr/bin/env bash
# Tries the safety rules against the real rules engines on this machine (scripts/rules-emulator.mjs). Needs Java 21.
# The Firebase tools are large and only this test uses them, so they go in a folder of their own, not in package.json.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
work=${RULES_WORK:-${TMPDIR:-/tmp}/lyrical-inventory-rules}
mkdir -p "$work" && cd "$work"
echo '{"type":"module","private":true}' > package.json
# The date keeps every package these pull in at the version this was written with.
npm_config_before=2026-12-21T22:00:00Z npm install --no-audit --no-fund \
  @firebase/rules-unit-testing@6.0.0 firebase@13.4.0 firebase-tools@15.32.1
cp "$repo/scripts/rules-emulator.mjs" "$repo/storage.rules" .
# The script loads the rules itself; only the Storage emulator won't start without a rules file.
echo '{"firestore":{},"database":{},"storage":{"rules":"storage.rules"}}' > firebase.json
RULES_DIR="$repo" npx firebase emulators:exec --only firestore,database,storage --project demo-inventory "node rules-emulator.mjs"
