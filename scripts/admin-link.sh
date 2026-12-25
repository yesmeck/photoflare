#!/usr/bin/env bash
# Prints a one-time link into the admin account, to add a passkey or set a new password: when every device is lost,
# or when nobody created the first account within an hour after setup. Needs access to the Cloudflare account, which is what proves you're the admin.
#   npm run admin-link            the live site, at the "address" in settings.jsonc
#   npm run admin-link -- https://photos.example.com   the live site, at another of its addresses
#   npm run admin-link -- --local local development
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_HIDE_BANNER=true
target=--remote
site=
if [ "${1:-}" = "--local" ]; then
  target=--local
  site=${2:-http://localhost:5173}
elif [ -n "${1:-}" ]; then
  site=${1%/}
  [[ $site =~ ^https://[^/]+$ ]] || { echo 'Give an address like https://photos.example.com' >&2; exit 1; }
fi
if [ "$target" = --local ]; then
  node scripts/config.mjs
else
  node scripts/config.mjs --live
  site=${site:-$(node scripts/config.mjs --get address)}
fi
[ -n "$site" ] || { echo 'Add "address" to settings.jsonc, like: "address": "https://photos.example.com"' >&2; exit 1; }

token=$(openssl rand -hex 32)
hash=$(printf %s "$token" | openssl dgst -sha256 -r | cut -d' ' -f1)
npx wrangler d1 execute DB "$target" --yes --command \
  "INSERT INTO invites (token_hash, user_id, name, expires_at) SELECT '$hash', id, name, (unixepoch() + 86400) * 1000 FROM users WHERE id = 'owner'" >/dev/null
echo "Open this within 24 hours, on the device you want to sign in with. It works once:"
echo "$site/join/$token"
