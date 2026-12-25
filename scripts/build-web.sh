#!/usr/bin/env bash
# Builds the app for browsers into dist/, which the Worker serves.
set -euo pipefail
cd "$(dirname "$0")/.."

# Workers Builds runs `npm run build` and then `npm run deploy`, which builds too. Once is enough.
built=.wrangler/built
if [ -n "${WORKERS_CI:-}" ]; then
  if [ -n "${WORKERS_CI_BUILD_UUID:-}" ] && [ "$(cat "$built" 2>/dev/null)" = "$WORKERS_CI_BUILD_UUID" ]; then exit 0; fi
  node scripts/config.mjs --live # Stops here, not after minutes, if the database is missing.
  . scripts/cloudflare-tools.sh
fi
vite() { npx vite build --logLevel warn -c vite.host.config.ts --mode "$1"; }

vite host
vite heic
vite password
(cd app && nsh package App.tsx --target web)
mkdir -p dist
find dist -mindepth 1 -delete # Not dist itself: `wrangler dev` is watching it.
# Cloudflare compresses on its own; copies would only be uploaded for nothing.
tar -C app/.nsh/out/Photoflare --exclude='*.br' --exclude='*.gz' -cf - . | tar -C dist -xf -
cp app/web/_headers app/web/heic.js app/web/password.js dist/
# These names change with their contents, so browsers never need to ask about them again.
(
  cd dist
  for entry in *; do
    case $entry in
      index.html | manifest.webmanifest | heic.js | password.js) continue ;;
      assets | icons | facades | browser.*) entry="$entry/*" ;;
    esac
    printf '/%s\n  Cache-Control: public, max-age=31536000, immutable\n' "$entry"
  done
) >>dist/_headers
if [ -n "${WORKERS_CI:-}" ]; then
  mkdir -p .wrangler
  echo "${WORKERS_CI_BUILD_UUID:-}" >"$built"
fi
