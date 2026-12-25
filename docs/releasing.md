# Releasing the apps

A release puts new versions of the Android and Linux apps on GitHub Releases, where downloaded apps find them. It doesn't touch
any website: that is `npm run deploy`.

1. Raise `version` and `build` in `app/nsh.json`, and describe the changes in `CHANGES.md`.
2. If `app/ext/photoflare-native`, `app/nsh.lock` or other settings in `app/nsh.json` changed since the last release, raise
   the first or second number of the version: 1.1.4 becomes 1.2.0. Installed apps take new code by itself only when those two
   numbers stay the same. Otherwise they offer to replace the whole app. The script checks this.
3. Commit and push to `main`.
4. Run `npm run release -- --build`. It runs the tests, builds and signs, and publishes nothing. The files are in
   `app/.nsh/release`, where you can try them.
5. Run `npm run release`. It does the same again, then asks you to type the version. Only then does it create the tag and
   the release on GitHub.

Every release has the app's code as a small signed package, which installed apps switch to by themselves, and the whole
apps, for new installs and for apps whose native code is too old to run the package.

## What you need

Linux on 64-bit x86, what [building the Android and Linux apps](apps.md#building-one) needs, the [keys](#keys), and the
[GitHub CLI](https://cli.github.com), signed in to an account that may publish in the repository.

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
