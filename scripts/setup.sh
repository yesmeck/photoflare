#!/usr/bin/env bash
# One-time setup: creates the R2 bucket and D1 database, writes settings.jsonc, then deploys.
# If it stops halfway, run it again: it continues where it was.
#   npm run setup
#   npm run setup -- --name family-photos   another name than "photos" for the site, the bucket and the database
#   npm run setup -- --use-existing         use what already has that name, without asking
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_HIDE_BANNER=true
config() { node scripts/config.mjs "$@"; }
stop() { printf '%s\n' "$@" >&2; exit 1; }

given= existing=
while [ $# -gt 0 ]; do
  case $1 in
    --name) given=${2:-}; shift ;;
    --use-existing) existing=yes ;;
    *) stop "Unknown option $1" ;;
  esac
  shift || stop "Give a name, like: npm run setup -- --name family-photos"
done
[ -z "$given" ] || [[ $given =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]] || stop "A name has 3 to 63 lowercase letters, digits and hyphens."

id=$(config --get database_id)
name=$(config --get name)
[ -z "$id" ] || [ -z "$(config --get address)" ] || stop "Already set up. Use: npm run deploy"
if [ -n "$given" ]; then
  [ -z "$id" ] || [ "$given" = "${name:-photos}" ] || stop "Setup already started with the name ${name:-photos}. Run it again without --name."
  name=$given
fi
name=${name:-photos}

# Exits with an error when signed out; without --json it doesn't.
who=$(npx wrangler whoami --json </dev/null) || {
  [[ $who != *'"loggedIn"'* ]] || stop "You are not signed in to Cloudflare. Run 'npx wrangler login', then 'npm run setup' again."
  stop "$who" "Could not check whether you are signed in to Cloudflare."
}
account=${CLOUDFLARE_ACCOUNT_ID:-$(config --get account_id)}
if [ -z "$account" ]; then
  accounts=$(node -e 'for (const a of JSON.parse(process.argv[1]).accounts ?? []) console.log(a.id, a.name)' "$who")
  if [ "$(grep -c . <<<"$accounts")" -gt 1 ]; then
    stop "You can use several Cloudflare accounts:" "$accounts" "" "Choose one by its ID, like: CLOUDFLARE_ACCOUNT_ID=<ID> npm run setup"
  fi
  account=${accounts%% *}
else
  save_account=$account
fi
[ -z "$account" ] || export CLOUDFLARE_ACCOUNT_ID=$account

# What an interrupted run made, so that the next one knows it isn't someone else's.
made() { grep -qxF "$1 $name $account" .wrangler/setup 2>/dev/null; }
remember() { mkdir -p .wrangler; echo "$1 $name $account" >>.wrangler/setup; }
# Whether something exists. Any other answer than yes or no ends the setup.
exists() {
  local missing=$1 out
  shift
  out=$(npx wrangler "$@" </dev/null 2>&1) && return 0
  [[ $out =~ $missing ]] && return 1
  stop "$out" "" "Could not check what is in your Cloudflare account. Nothing was changed."
}
# Its ID and what is known about it. The list of the account: `d1 info` would use the ID in wrangler.jsonc.
database() {
  npx wrangler d1 list --json </dev/null | node -e '
    const list = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const d = list.find((d) => d.name === process.argv[1]);
    if (d) console.log([d.uuid, d.created_at && `created ${d.created_at.slice(0, 10)}`].filter(Boolean).join(" "));' "$name"
}

if [ -z "$id" ]; then
  found=() bucket=
  if exists 'code: (10007|10090)' deployments list --name "$name" --json; then found+=("- a Worker (website) called $name. Setup would replace it"); fi
  if exists 'code: 10006' r2 bucket info "$name" --json; then
    bucket=yes
    made bucket || found+=("- an R2 bucket called $name. Setup would add photos to it")
  fi
  db=$(database)
  [ -z "$db" ] || made database || found+=("- a D1 database called $name (${db#* }). Setup would add tables to it")

  if [ ${#found[@]} -gt 0 ] && [ -z "$existing" ]; then
    printf '%s\n' "Your Cloudflare account already has:" "${found[@]}" "" \
      "Only use them if they are from an earlier Photoflare of yours. Its photos are then kept." >&2
    answer=
    if [ -t 0 ]; then read -rp "Use them? [y/N] " answer || true; fi
    [[ $answer =~ ^[Yy]([Ee][Ss])?$ ]] || stop "" "Nothing was changed. To leave them alone, choose another name:" \
      "  npm run setup -- --name family-photos" "To use them:" "  npm run setup -- --use-existing"
  fi

  if [ -z "$bucket" ]; then
    npx wrangler r2 bucket create "$name" </dev/null
    remember bucket
  fi
  if [ -z "$db" ]; then
    npx wrangler d1 create "$name" </dev/null
    remember database
    db=$(database)
  fi
  id=${db%% *}
  [ -n "$id" ] || stop "Could not read the ID of the database. Run 'npm run setup' again."
  settings=("database_id=$id")
  [ "$name" = photos ] || settings+=("name=$name")
  [ -z "${save_account:-}" ] || settings+=("account_id=$save_account")
  config --set "${settings[@]}"
fi

# Not a pipe: Wrangler may have to ask something, such as a name for your first workers.dev address.
output=$(mktemp)
trap 'rm -f "$output"' EXIT
WRANGLER_OUTPUT_FILE_PATH=$output npm run deploy
site=$(grep '"type":"deploy"' "$output" | grep -oE 'https://[^" /]+\.workers\.dev' | head -1 || true)
[ -n "$site" ] || stop "Your site is online, but its address could not be read. Add it to settings.jsonc, like:" \
  '  "address": "https://photos.example.com"' "Then run: npm run admin-link"
config --set "address=$site"
if made database; then
  printf '%s\n' "" "Your library is online. Open it now and create your account:" "" "  $site" "" \
    "Do it right away: whoever opens it first can become the admin. For safety, that is only possible for an hour." \
    "If the time is over, run 'npm run admin-link' for a private link."
else
  # Someone may already have an account in there, and then the page for the first one doesn't open.
  npm run -s admin-link
fi
rm -f .wrangler/setup
