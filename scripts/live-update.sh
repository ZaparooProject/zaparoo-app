#!/usr/bin/env bash
# Builds, signs and publishes a live update bundle for one native build.
#
#   LIVE_UPDATE_CHANNEL=production-34 VITE_RELEASE_KEY=live:2.2.0-ota.1 npm run live-update
#   npm run live-update -- --dry-run    # build, sign and verify, no upload
#
# The bundle is a zip of dist/, signed with live-update-private.pem (SHA-256
# with RSA, checked by the plugin against publicKey in capacitor.config.ts).
# It goes to the zaparoo-updates Bunny storage zone, served at
# https://updates.zaparoo.org/ZaparooProject/zaparoo-app/live/<channel>/.
# The zip is uploaded and read back from the CDN before the channel's
# manifest.json is replaced, so the manifest never points at a missing file.
#
# Uploading needs BUNNY_STORAGE_PASSWORD (the storage zone password), from
# the environment or from .env.live-update.local.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

dry_run=false
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=true ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

base_url="https://updates.zaparoo.org/ZaparooProject/zaparoo-app/live"
storage_zone="${BUNNY_STORAGE_ZONE:-zaparoo-updates}"
storage_endpoint="${BUNNY_STORAGE_ENDPOINT:-https://storage.bunnycdn.com}"
storage_prefix="ZaparooProject/zaparoo-app/live"
private_key="live-update-private.pem"

channel="${LIVE_UPDATE_CHANNEL:-}"
release_key="${VITE_RELEASE_KEY:-}"

fail() { echo "live-update: $*" >&2; exit 1; }

[[ "$channel" =~ ^production-[0-9]+$ ]] ||
  fail "LIVE_UPDATE_CHANNEL must be the versioned channel of the target build, e.g. production-34"
[[ "$release_key" =~ ^live:[0-9A-Za-z.+-]+$ ]] ||
  fail "VITE_RELEASE_KEY must be the live release key, e.g. live:2.2.0-ota.1"
[[ "${VITE_DISABLE_LIVE_UPDATE_SYNC:-}" != "true" ]] ||
  fail "VITE_DISABLE_LIVE_UPDATE_SYNC=true is for local test builds, not live updates"
[[ -f "$private_key" ]] || fail "$private_key not found in the project root"
# Without these the bundle builds but ships without production keys.
for required in .env src/firebase.json; do
  [[ -f "$required" ]] || fail "$required not found; live updates need the production build files"
done

for tool in zip openssl curl jq; do
  command -v "$tool" >/dev/null || fail "$tool is required"
done

sha256() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }

# Runs share dist/ and the output folder, so only one may run at a time.
lock="$root/live-update-out/.lock"
mkdir -p "$root/live-update-out"
mkdir "$lock" 2>/dev/null ||
  fail "another live update run is in progress (or remove $lock if one was killed)"
work=$(mktemp -d)
trap 'rm -rf "$work" "$lock"' EXIT

# A publish keeps its files private to this run; a dry run leaves them in
# live-update-out/<channel> for inspection.
if $dry_run; then
  out="$root/live-update-out/$channel"
  rm -rf "$out"
else
  out="$work/out"
fi
mkdir -p "$out"

# A bundle built with update checks off can never be replaced by another live
# update. The shell value overrides any .env file, so always build with checks
# on, then make sure the build really has them.
VITE_DISABLE_LIVE_UPDATE_SYNC=false npm run build:web
[[ -f dist/index.html ]] || fail "dist/index.html is missing"
! grep -rqF "LiveUpdate: Sync disabled for this build" dist ||
  fail "the build has live update checks turned off"
(cd dist && zip -qrX "$out/bundle.zip" .)

checksum=$(sha256 "$out/bundle.zip")
openssl dgst -sha256 -sign "$private_key" -out "$work/signature.bin" "$out/bundle.zip"
signature=$(openssl base64 -A -in "$work/signature.bin")

# Check the signature against the public key the app ships with, so a key
# mismatch fails here instead of on every phone.
public_key=$(grep -o -- '-----BEGIN PUBLIC KEY-----[^"]*-----END PUBLIC KEY-----' capacitor.config.ts) ||
  fail "publicKey not found in capacitor.config.ts"
{
  echo "-----BEGIN PUBLIC KEY-----"
  printf '%s' "$public_key" | sed -e 's/-----[A-Z ]*-----//g' | fold -w 64
  echo
  echo "-----END PUBLIC KEY-----"
} > "$work/public.pem"
openssl dgst -sha256 -verify "$work/public.pem" -signature "$work/signature.bin" "$out/bundle.zip" >/dev/null ||
  fail "the signature does not match the publicKey in capacitor.config.ts"

bundle_id="${release_key#live:}-${checksum:0:12}"
bundle_id="${bundle_id//[^0-9A-Za-z._-]/-}"
bundle_url="$base_url/$channel/$bundle_id.zip"
mv "$out/bundle.zip" "$out/$bundle_id.zip"

jq -n \
  --arg bundleId "$bundle_id" \
  --arg releaseKey "$release_key" \
  --arg url "$bundle_url" \
  --arg checksum "$checksum" \
  --arg signature "$signature" \
  --arg createdAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg commit "$(git rev-parse HEAD)" \
  '{bundleId: $bundleId, releaseKey: $releaseKey, url: $url, checksum: $checksum, signature: $signature, createdAt: $createdAt, commit: $commit}' \
  > "$out/manifest.json"

echo "Bundle $bundle_id for $channel ($release_key), sha256 $checksum"
echo "Signature verified against capacitor.config.ts"

if $dry_run; then
  echo "Dry run: not uploaded. Files are in $out"
  exit 0
fi

if [[ -z "${BUNNY_STORAGE_PASSWORD:-}" && -f .env.live-update.local ]]; then
  # shellcheck source=/dev/null
  BUNNY_STORAGE_PASSWORD=$(set -a; . ./.env.live-update.local; printf '%s' "${BUNNY_STORAGE_PASSWORD:-}")
fi
[[ -n "${BUNNY_STORAGE_PASSWORD:-}" ]] ||
  fail "BUNNY_STORAGE_PASSWORD is not set (environment or .env.live-update.local)"

# The password goes in a header file so it never shows in the process list.
umask 077
printf 'AccessKey: %s\n' "$BUNNY_STORAGE_PASSWORD" > "$work/auth-header"

upload() {
  curl -fsS -X PUT -H @"$work/auth-header" -H "Content-Type: $3" \
    --data-binary @"$1" "$storage_endpoint/$storage_zone/$storage_prefix/$channel/$2" >/dev/null
}

upload "$out/$bundle_id.zip" "$bundle_id.zip" application/zip
curl -fsS -o "$work/check.zip" "$bundle_url"
[[ "$(sha256 "$work/check.zip")" == "$checksum" ]] ||
  fail "the CDN copy of $bundle_url does not match; manifest not updated"

upload "$out/manifest.json" manifest.json application/json
echo "Published $base_url/$channel/manifest.json"
