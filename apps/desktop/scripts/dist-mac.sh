#!/bin/sh
# Builds the signed, notarized Mac app (dmg and zip, Apple silicon) into dist/.
# Needs a "Developer ID Application" certificate for APPLE_TEAM_ID in the
# login keychain, and a notary profile in APPLE_KEYCHAIN_PROFILE.
# Publish the .zip (or .dmg) as the Mac app on Platform console → Apps; the
# Swift Mac app's updater and this app's own updater both install it.
set -eu
cd "$(dirname "$0")/.."
: "${APPLE_TEAM_ID:?Set APPLE_TEAM_ID to your Apple Developer Team ID}"
: "${APPLE_KEYCHAIN_PROFILE:?Set APPLE_KEYCHAIN_PROFILE to your notarytool keychain profile}"
if ! security find-identity -v -p codesigning | grep -q "Developer ID Application: .*(${APPLE_TEAM_ID})"; then
  echo "No Developer ID Application certificate for team ${APPLE_TEAM_ID} in the keychain." >&2
  echo "Add one in Xcode → Settings → Accounts → Manage Certificates → + → Developer ID Application." >&2
  exit 1
fi
npm run build:scanner
sh native/invoice-reader/build.sh
APPLE_KEYCHAIN_PROFILE="${APPLE_KEYCHAIN_PROFILE}" npx electron-builder --mac --publish never
ls -lh dist/*.dmg dist/*.zip
