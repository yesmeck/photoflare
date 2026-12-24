# Photoflare

Private photo and video libraries for you and the people you invite, on Cloudflare: one Worker, one R2 bucket, one
D1 database.

- Upload photos, videos and folders by drag and drop. Exact duplicates are skipped.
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
| `npm run dev` | Local development on http://localhost:5173. Sign in with `npm run admin-link -- --local` |
| `npm test` / `npm run typecheck` | API tests in the Workers runtime / types |

The address of the site is `homepage` in `package.json`. Passkeys belong to that address: after a move to another
domain, everyone needs a new link.

## People

The admin invites people from the Account page; there is no public sign-up. Links work once (7 days for an invite, 24
hours for adding a device) and are stored only as hashes. Blocking someone signs them out and pauses their share links;
a blocked person can then be deleted along with their files.

Libraries are private between users in the app. Whoever controls the Cloudflare account can still read the bucket and
database directly.

## How it works

The browser does the heavy work (hashing, EXIF, HEIC decoding, thumbnails), so the Worker fits the free plan's
10 ms CPU limit. An upload is: reserve a row → send thumbnail, preview and original → commit. Photos only become
visible at commit, which checks that all three files are in R2. Files over 32 MB go up in parts.

| R2 key | |
|---|---|
| `originals/<id>.<ext>` | Your file, byte for byte |
| `previews/<id>` | Up to 2560 px, metadata removed |
| `thumbs/<id>` | Up to 640 px |

`src/worker/library.ts` owns all photo and album access and filters every query by user; `src/worker/auth.ts` owns
passkeys, sessions and links; `src/web/ingest.ts` owns everything done to a file before upload.

## Backups

Trash and D1 Time Travel cover recent mistakes, not account loss. For a real copy:

    rclone sync r2:photos/originals ./backup/originals
    npx wrangler d1 export photos --remote --output backup/photos.sql
