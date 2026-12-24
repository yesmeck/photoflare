#!/usr/bin/env bash
# One-time setup: creates the R2 bucket and D1 database, then deploys.
set -euo pipefail
cd "$(dirname "$0")/.."
PLACEHOLDER=00000000-0000-0000-0000-000000000000
export WRANGLER_HIDE_BANNER=true

if ! grep -q "$PLACEHOLDER" wrangler.jsonc; then
  echo "Already set up. Use: npm run deploy" >&2
  exit 1
fi
npx wrangler whoami >/dev/null 2>&1 || { echo "Run 'npx wrangler login' first." >&2; exit 1; }

npx wrangler r2 bucket info photos >/dev/null 2>&1 || npx wrangler r2 bucket create photos </dev/null
# `d1 info` would resolve the name through the placeholder in wrangler.jsonc, so look it up in the account's list.
database_id() {
  npx wrangler d1 list --json | node -e '
    const list = JSON.parse(require("fs").readFileSync(0, "utf8"));
    console.log(list.find((d) => d.name === "photos")?.uuid ?? "");'
}
id=$(database_id)
if [ -z "$id" ]; then
  npx wrangler d1 create photos </dev/null
  id=$(database_id)
fi
[ -n "$id" ] || { echo "Could not read the database id." >&2; exit 1; }
sed -i.bak "s/$PLACEHOLDER/$id/" wrangler.jsonc && rm wrangler.jsonc.bak

npm run build
npx wrangler d1 migrations apply photos --remote
npx wrangler deploy | tee /dev/stderr | grep -oE 'https://[^ ]+\.workers\.dev' | head -1 | while read -r site; do
  npm pkg set homepage="$site"
done
npm run -s admin-link
