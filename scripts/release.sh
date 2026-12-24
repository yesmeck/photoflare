#!/usr/bin/env bash
# Publishes the version in app/nsh.json, with the notes in CHANGES.md, to GitHub Releases, where installed apps look.
# Every release carries both the app's code, which installed apps switch to by themselves, and whole apps for
# those that need new native code too.
#   scripts/release.sh          build, check, publish
#   scripts/release.sh --build  stop before publishing; the files are in app/.nsh/release
set -euo pipefail
cd "$(dirname "$0")/.."

KEYS=${PHOTOFLARE_KEYS:-$HOME/.config/photoflare/keys}
REPO=$(node -p 'require("./scripts/updater.json").github')
APP_ID=$(node -p 'require("./app/nsh.json").id')
VERSION=$(node -p 'require("./app/nsh.json").version')
BUILD=$(node -p 'require("./app/nsh.json").build')
TAG=v$VERSION
OUT=$PWD/app/.nsh/release
CRATE=app/ext/photoflare-native
export RUSTUP_TOOLCHAIN=$(sed -n 's/^channel = "\(.*\)"/\1/p' app/rust-toolchain.toml)

fail() { echo "error: $*" >&2; exit 1; }
publishing() { [[ ${1:-} != --build ]]; }

for file in root.secret release.secret release.pub update.secret android.jks android.password; do
  [[ -f $KEYS/$file ]] || fail "$KEYS/$file is missing. Installed apps only accept updates signed with the original keys."
done
if publishing "$@"; then
  [[ -z $(git status --porcelain) ]] || fail "commit your changes first"
  git fetch --quiet --tags origin
  [[ $(git rev-parse HEAD) == $(git rev-parse origin/main) ]] || fail "release from an up-to-date, pushed main"
fi
git rev-parse --quiet --verify "refs/tags/$TAG" >/dev/null && fail "$TAG is already released: raise \"version\" and \"build\" in app/nsh.json"

previous=$(git tag --list 'v*' --sort=-version:refname | head -1)
if [[ -n $previous ]]; then
  [[ $(printf '%s\n' "${previous#v}" "$VERSION" | sort -V | tail -1) == "$VERSION" ]] || fail "$VERSION is older than $previous"
  old_build=$(git show "$previous:app/nsh.json" | node -p 'JSON.parse(require("fs").readFileSync(0)).build')
  ((BUILD > old_build)) || fail "raise \"build\" in app/nsh.json above $old_build, or installed apps ignore this version"
  # Installed apps judge by this number whether their native code can run the new app code.
  crate_version() { sed -n 's/^version = "\(.*\)"/\1/p' | head -1; }
  if ! git diff --quiet "$previous" -- $CRATE/src $CRATE/Cargo.toml &&
    [[ $(git show "$previous:$CRATE/Cargo.toml" | crate_version) == $(crate_version <$CRATE/Cargo.toml) ]]; then
    fail "the native code changed since $previous: raise \"version\" in $CRATE/Cargo.toml"
  fi
  ! git diff --quiet "$previous" -- CHANGES.md || fail "CHANGES.md still describes $previous"
fi

echo "== Checking $VERSION (build $BUILD)"
npm ci
npm run build # Also makes the browser half, which the app's tests load.
npm run typecheck
npm test
(cd app && nsh test)

echo "== Building"
# Only these builds look for updates. One that somebody makes for themselves must not turn into this repository's.
cp app/nsh.json app/.nsh/nsh.json.original
trap 'cp app/.nsh/nsh.json.original app/nsh.json' EXIT
node -e '
  const fs = require("fs");
  const app = JSON.parse(fs.readFileSync("app/nsh.json", "utf8"));
  fs.writeFileSync("app/nsh.json", JSON.stringify({ ...app, updater: require("./scripts/updater.json") }, null, 2));
'
rm -rf "$OUT"
mkdir -p "$OUT"
(
  cd app
  nsh package App.tsx --target linux -o "$OUT/build"
  NSH_KEYSTORE_PASSWORD=$(cat "$KEYS/android.password") \
    nsh package App.tsx --target android --abi arm64-v8a --keystore "$KEYS/android.jks" --key-alias photoflare -o "$OUT/build"
  # Made anew each time, so it never runs out between releases.
  nsh certify --root "$KEYS/root.secret" --key "$KEYS/release.pub" --apps "$APP_ID" -o "$OUT/build/release.cert"
  nsh publish --key "$KEYS/release.secret" --cert "$OUT/build/release.cert" -o "$OUT/$APP_ID-$BUILD.nshpkg"
)
LINUX=Photoflare-$VERSION-linux-$(uname -m).tar.gz
APK=Photoflare-$VERSION-android.apk
cp "$OUT/build/$LINUX" "$OUT/$LINUX"
cp "$OUT/build/Photoflare.apk" "$OUT/$APK"
(cd "$OUT" && nsh update-manifest "$LINUX" --package "$APP_ID-$BUILD.nshpkg" --entry ../.. --notes ../../../CHANGES.md \
  --key "$KEYS/update.secret" --base-url "https://github.com/$REPO/releases/download/$TAG" \
  --link "android=https://github.com/$REPO/releases/download/$TAG/$APK" -o .)
node -p 'require("./scripts/updater.json").packages.roots[0]' >"$OUT/build/root.pub"
nsh verify "$OUT/$APP_ID-$BUILD.nshpkg" --root "$OUT/build/root.pub"

cp app/.nsh/nsh.json.original app/nsh.json

publishing "$@" || { echo "Built in $OUT, not published."; exit; }
echo "== Publishing $TAG"
# Uploads to a draft first, so no app sees a half-finished release.
gh release create "$TAG" --repo "$REPO" --target "$(git rev-parse HEAD)" --title "Photoflare $VERSION" --notes-file CHANGES.md \
  "$OUT/$LINUX" "$OUT/$APK" "$OUT/$APP_ID-$BUILD.nshpkg" "$OUT/latest.json" "$OUT/latest.json.sig"
git fetch --quiet --tags origin
