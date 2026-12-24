# Releasing the apps

A release puts new versions of the Android and Linux apps on GitHub Releases, where downloaded apps find them. It doesn't touch
any website: that is `npm run deploy`.

1. Raise `version` and `build` in `app/nsh.json`, and describe the changes in `CHANGES.md`.
2. If `app/ext/photoflare-native` changed since the last release, raise `version` in its `Cargo.toml`. Apps use it to tell
   whether they can run the new code. While it is 0.x, raise the middle number when existing calls change.
3. Commit, push to `main`, and run `npm run release`. It runs the tests, builds, signs and publishes.
   `npm run release -- --build` stops before publishing.

Every release has the app's code as a small signed package, which installed apps switch to by themselves, and the whole
apps, for new installs and for apps whose native code is too old to run the package.

## Keys

The release script reads them from `~/.config/photoflare/keys`, or from the folder in `PHOTOFLARE_KEYS`. Never commit them.

| File | |
|---|---|
| `root.secret` | Vouches for the release key. Apps trust its public half |
| `release.secret`, `release.pub` | Signs the code packages |
| `update.secret` | Signs the list of what a release contains |
| `android.jks`, `android.password` | Signs the APK |

**Keep a copy somewhere safe and private.** Without them, nobody's app can update again and everyone has to install a new one by
hand. Anyone who has them can make the apps run their code.

## In a fork

Make your own keys, then put your repository and the contents of `update.pub` and `root.pub` in `scripts/updater.json`, and
change `id` in `app/nsh.json`:

```sh
mkdir -p ~/.config/photoflare/keys && cd ~/.config/photoflare/keys && umask 077
for key in root release update; do nsh keygen $key; done
openssl rand -hex 24 > android.password
keytool -genkeypair -keystore android.jks -storetype PKCS12 -alias photoflare -keyalg RSA -keysize 4096 -validity 10950 \
  -dname "CN=Photoflare" -storepass:file android.password -keypass:file android.password
```
