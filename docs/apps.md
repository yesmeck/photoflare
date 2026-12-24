# Building and using the apps

The website does everything except back up a device by itself. For that there is an app, made from the same code. There are
no ready-made downloads, so you build it yourself.

The apps have had less testing than the website. The tests of their shared code run on Linux; new features were not
checked on real phones, Macs or Windows computers.

## Building one

You need what [Getting started](../README.md#what-you-need) lists, and:

| For | Build on | Also needed |
|---|---|---|
| Android | macOS, Windows or Linux | The Android SDK with its NDK, a JDK, and `ANDROID_HOME` set to where the SDK is |
| Linux | Linux | The development packages of GTK 4.14 or newer, Pango and WebKitGTK 6.0 |
| macOS | macOS | Xcode's command line tools |
| Windows | Windows | Visual Studio's C++ build tools |
| iPhone and iPad | macOS | Xcode. To install it on a device, also an Apple signing identity and a provisioning profile |

This table follows the documentation of [NSH 0.9](https://nsh.dev/versions/v0.9.0/docs/installation) and
[its packaging](https://nsh.dev/versions/v0.9.0/docs/packaging), which has the details for each system.

Add the Rust targets for the devices you build for. `app/ext/photoflare-native/rust-toolchain.toml` names the Rust version.
For Android:

```sh
rustup target add --toolchain 1.100.1 aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
```

Then build:

```sh
cd app
nsh package --target android
```

The other targets are `linux`, `macos`, `windows`, `ios` and `ios-simulator`. The result is in `app/.nsh/out/`.

To sign the app as your own, for iOS or an app store, first change `id` in `app/nsh.json` to one that belongs to you.

## Connecting it

1. Open the app. Under **Library address**, replace what is there with the address of **your** library. The field starts with
   the address of another one.
2. Press **Continue in browser**. Your library opens. Sign in with your passkey if it asks, and press **Connect**.
3. The app opens again. If it doesn't, copy the code from the browser into the app. The code works once, for five minutes.

The app can see, add, change and delete everything in your library. It can't manage passkeys, people or other apps. Connected
apps are listed on the Account page in the browser, where you can disconnect them.

## Backing up

Open **Back up** and choose what to back up: your photo library on a phone or tablet, or folders on a computer.

- Backing up runs **only while the app is open**. It can start by itself when you open the app, and on phones and tablets it can
  wait for Wi-Fi.
- It copies one way. Deleting a photo online leaves the one on the device alone.
- On Android it needs Android 11 or newer.
- Whether the app can read HEIC and AVIF photos depends on the device.

## Freeing up space

**Remove backed-up items** deletes photos from the device once they are safely stored. Right before removing a file, the app asks
the server about it. It only removes files whose original is stored, is not in the trash and hasn't changed since it was
uploaded.

| On | Where removed photos go |
|---|---|
| Android | You choose: the phone's trash, or deleted for good |
| iPhone and iPad | Removed from the photo library, **and from iCloud Photos too** |
| Computers | The trash |
