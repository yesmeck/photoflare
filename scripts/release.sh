#!/usr/bin/env bash
# Publishes the version in app/nsh.json, with the notes in CHANGES.md, to GitHub Releases, where installed apps look.
# Every release carries both the app's code, which installed apps switch to by themselves, and whole apps for
# those that need new native code too.
#   scripts/release.sh          build, check, ask, publish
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

# Anything unexpected must not end up publishing. npm keeps `--build` for itself when the `--` before it is missing.
[[ -z ${npm_config_build:-} ]] || fail "write it as: npm run release -- --build"
case "$#:${1:-}" in
  0:) publish=1 ;;
  1:--build) publish= ;;
  *) fail "unknown arguments: $*. Only --build is known" ;;
esac

for tool in nsh cargo node unzip ${publish:+gh}; do
  command -v "$tool" >/dev/null || fail "$tool is missing. docs/releasing.md lists what a release needs"
done
for file in root.secret release.secret release.pub update.secret android.jks android.password; do
  [[ -f $KEYS/$file ]] || fail "$KEYS/$file is missing. Installed apps only accept updates signed with the original keys."
done
# Signed with other keys than the ones apps trust, a release would look fine here and be refused everywhere.
node -e '
  const { createPrivateKey, createPublicKey } = require("crypto");
  const read = (name) => require("fs").readFileSync(`${process.argv[1]}/${name}`, "utf8").trim();
  const publicOf = (name) => {
    const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(read(name), "base64")]);
    const key = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    return createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  };
  const { publicKey, packages } = require("./scripts/updater.json");
  const wrong = [["root.secret", packages.roots], ["update.secret", [publicKey]], ["release.secret", [read("release.pub")]]]
    .filter(([name, expected]) => !expected.includes(publicOf(name)));
  for (const [name] of wrong) console.error(`error: ${name} is not the key that ${name === "release.secret" ? "release.pub" : "scripts/updater.json"} belongs to`);
  process.exit(wrong.length && 1);
' "$KEYS"

if [[ $publish ]]; then
  [[ -t 0 ]] || fail "publishing asks first, so it needs a terminal"
  gh auth status >/dev/null 2>&1 || fail "sign in to GitHub first: gh auth login"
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
  # Installed apps only take new code whose version starts with the same two numbers. Others replace the whole app.
  native_settings() { node -p 'const { version, build, ...rest } = JSON.parse(require("fs").readFileSync(0)); JSON.stringify(rest)'; }
  first_two() { cut -d. -f1,2 <<<"${1#v}"; }
  if [[ $(first_two "$previous") == $(first_two "$VERSION") ]]; then
    git diff --quiet "$previous" -- $CRATE/src $CRATE/Cargo.toml app/nsh.lock app/rust-toolchain.toml &&
      [[ $(git show "$previous:app/nsh.json" | native_settings) == "$(native_settings <app/nsh.json)" ]] ||
      fail "the native code or the settings in app/nsh.json changed since $previous: raise the first or second number of \"version\""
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
# The compiler notes where each source file was, which would put your user name and folders into every app.
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/build --remap-path-prefix=$PWD=/build/photoflare"
export CFLAGS="${CFLAGS:-} -ffile-prefix-map=$HOME=/build"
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

# Nothing about the computer it was built on may go out with it.
LOOK=$OUT/build/look
mkdir -p "$LOOK/linux" "$LOOK/android"
tar -xzf "$OUT/$LINUX" -C "$LOOK/linux"
unzip -q "$OUT/$APK" -d "$LOOK/android"
cp "$OUT/$APP_ID-$BUILD.nshpkg" "$OUT/latest.json" "$LOOK"
if grep -rlaF -e "$HOME" -e "$PWD" "$LOOK"; then fail "these files contain paths of this computer"; fi

[[ $publish ]] || { echo "Built in $OUT, not published."; exit; }
read -rp "Publish $TAG to $REPO, for every installed app? Type $VERSION to go ahead: " answer
[[ $answer == "$VERSION" ]] || fail "not published. The files are in $OUT"
echo "== Publishing $TAG"
# Uploads to a draft first, so no app sees a half-finished release.
gh release create "$TAG" --repo "$REPO" --target "$(git rev-parse HEAD)" --title "Photoflare $VERSION" --notes-file CHANGES.md \
  "$OUT/$LINUX" "$OUT/$APK" "$OUT/$APP_ID-$BUILD.nshpkg" "$OUT/latest.json" "$OUT/latest.json.sig"
git fetch --quiet --tags origin
