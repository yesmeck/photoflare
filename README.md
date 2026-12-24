# Photoflare

Private photo and video libraries for you and the people you invite, on Cloudflare: one Worker, one R2 bucket, one
D1 database.

One app for phones, tablets, computers and the web, from one codebase in `app/`, built with [NSH](https://nsh.dev).

- Upload photos, videos and folders by drag and drop. Exact duplicates are skipped.
- Back up the photos on a phone, tablet or computer, then remove the copies that are safely stored.
- Look back at photos taken on today's date in earlier years.
- Browse by date, search, tag, favorite, group into albums.
- Share an album by link. Visitors get resized copies with no location or camera data, never originals.
- Everyone signs in with a passkey and has their own library. The admin sees how much people store, not what.
- Deleted items stay in the trash for 30 days.

## Commands

| | |
|---|---|
| `npm run setup` | First deploy: creates the bucket and database |
| `npm run admin-link` | Prints a one-time link that adds a passkey to the admin account. Use it after setup, or if you lose every passkey |
| `npm run deploy` | Every later deploy: build, migrate, deploy |
| `npm run build` | Builds the app for browsers into `dist/` |
| `npm run dev` | Builds and serves it on http://localhost:5173. Sign in with `npm run admin-link -- --local` |
| `npm test` / `npm run typecheck` | API tests in the Workers runtime / types |
| `cd app && nsh package --target android` | An APK. Also `linux`, `macos`, `windows` and `ios` |
| `cd app && nsh test` | Tests of what may be removed from a device, and of the code that reads its photos |

Building needs [NSH 0.9](https://nsh.dev) and the Rust toolchain named in `app/ext/photoflare-native/rust-toolchain.toml`.

The Worker, bucket and database are still called `photos`, the project's first name. Passkeys belong to the address,
so renaming the Worker would lock everyone out.

The address of the site is `homepage` in `package.json`. Passkeys belong to that address: after a move to another
domain, everyone needs a new link.

## People

The admin invites people from the Account page; there is no public sign-up. Links work once (7 days for an invite, 24
hours for adding a device) and are stored only as hashes. Blocking someone signs them out and pauses their share links;
a blocked person can then be deleted along with their files.

Libraries are private between users in the app. Whoever controls the Cloudflare account can still read the bucket and
database directly.

## Apps

An app connects through the browser: it opens the site, you approve it there with your passkey, and it gets a token of
its own. Connected apps are listed on the Account page and can be disconnected there. An app can't manage passkeys,
people or other apps.

Backing up runs while the app is open; there is no background sync. It copies one way: deleting a photo online leaves
the one on the device alone.

"Free up space" asks the server about each file right before removing it, and only removes files whose original is
stored and not in the trash, and that haven't changed since they were uploaded. On Android you choose between the
system's trash and deleting for good. On iOS, removing a photo also removes it from iCloud Photos. On computers, files
go to the trash.

## How it works

The device does the heavy work (hashing, EXIF, HEIC decoding, thumbnails), so the Worker fits the free plan's
10 ms CPU limit. An upload is: reserve a row → send thumbnail, preview and original → commit. Photos only become
visible at commit, which checks that all three files are in R2. Files over 32 MB go up in parts.

| R2 key | |
|---|---|
| `originals/<id>.<ext>` | Your file, byte for byte |
| `previews/<id>` | Up to 2560 px, metadata removed |
| `thumbs/<id>` | Up to 640 px |

`src/worker/library.ts` owns all photo and album access and filters every query by user; `src/worker/auth.ts` owns
passkeys, sessions and links; `src/worker/devices.ts` owns connected apps. Before upload, `app/web/ingest.ts` prepares
files in a browser and `app/ext/photoflare-native` does everywhere else.

## Memories

"On this day" goes by the calendar of the device you look at it on and the date the camera wrote down. Photos from 29
February also show up on the 28th in years without one. Files that don't say when they were taken only have the date
they last changed, so they are left out until you set a date in their details. For photos uploaded before the library
kept track of that, it can't tell the difference and shows them.

## Backups

Trash and D1 Time Travel cover recent mistakes, not account loss. For a real copy:

    rclone sync r2:photos/originals ./backup/originals
    npx wrangler d1 export photos --remote --output backup/photos.sql
