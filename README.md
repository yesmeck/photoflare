# Photoflare

Private photo and video libraries for you and the people you invite, on Cloudflare: one Worker, one R2 bucket, one
D1 database.

One app for phones, tablets, computers and the web, from one codebase in `app/`, built with [NSH](https://nsh.dev).

- Upload photos, videos and folders by drag and drop. Exact duplicates are skipped.
- Import folders from [other R2 buckets](#importing), as the admin.
- Back up the photos on a phone, tablet or computer, then remove the copies that are safely stored.
- Look back at photos taken on today's date in earlier years.
- See where photos and videos were taken on a map.
- Find photos that look alike, such as resized or recompressed copies, and choose which to keep.
- Browse by date, search, tag, favorite, group into albums.
- Optionally, find photos by what is in them ("beach", "receipt"). [Off by default](#search-by-content), because it can cost money.
- Share an album by link. Visitors get resized copies with no location or camera data, never originals.
- Invite people to add to an album. Everyone keeps their own photos.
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

The address of the site is `homepage` in `package.json`; `npm run admin-link` uses it.

## More than one address

A passkey only works at the address where it was made. To let people move to a new address, or use both, list **every**
address in use, old ones included:

    npx wrangler secret put ADDRESSES
    https://photos.example.com, https://photos.example.workers.dev

It takes effect at once and stays through deploys. The sign-in page then offers "Continue at …" for the other addresses.
People sign in there with the passkey they have, and a link that works once, for 15 minutes, brings them back to add a
passkey for the new address. "Other addresses" on the Account page does the same. Both addresses open the same library.

- Passkeys are then only made and accepted at the listed addresses. Leave one out and the passkeys made there stop working.
- The sign-in page shows the list to anyone who opens it.
- Keep the old address on until everyone has moved. Share links, invitations and installed apps that use it need it too.
  An app moves when you disconnect it and connect it again with the new address.
- Lost the old address already? `npm run admin-link -- https://photos.example.com` lets the admin in at the new one, and
  "New sign-in link" under People does it for everyone else.

## People

The admin invites people from the Account page; there is no public sign-up. Links work once (7 days for an invite, 24
hours for adding a device) and are stored only as hashes. Blocking someone signs them out and pauses their share links
and what they added to other people's albums;
a blocked person can then be deleted along with their files.

Libraries are private between users in the app, except for what they put in albums they add to together. Whoever controls the Cloudflare account can still read the bucket and
database directly.

## Albums several people add to

An album's owner invites people from its People page with a link: it works once, for 7 days, for anyone who has an
account here. There is no list of accounts to pick from, so nobody learns who else has one.

| | Owner | Contributor |
|---|---|---|
| Look at everything in the album, and at who adds to it | yes | yes |
| Add photos from their own library | yes | yes |
| Take photos out of the album | any | their own |
| Rename, delete or share the album, invite and remove people | yes | no |

A photo stays in the library of the person who added it, counts towards their storage, and only they can edit or
delete it. Everyone else, the album's owner included, sees what a share link shows: resized copies and the
description, with no original, file name, location, camera, tags or favorite, and never on their map, in their
memories or by searching for any of these. A share link on the album shows contributors' photos too.

When a contributor leaves or is removed, the photos they added leave the album with them and stay in their library.
Coming back takes a new link and starts empty. Copies a browser already loaded can stay in its cache for up to an hour.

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

## Importing

The admin can copy photos and videos from other R2 buckets **in the same Cloudflare account** into their own library:
Account → Import photos, in a browser. Choose a bucket, then folders. "Continue" checks how much there is, and "Start
import" copies it. Until one of these is set up, that page says so and does nothing else.

**All buckets, with a read-only key.** The page then lists every bucket but the library's own.

1. In the Cloudflare dashboard, open R2 object storage. Under Account Details, next to API Tokens, press Manage.
2. Press Create Account API token. Permission: **Admin Read only**, the only one that can list buckets and read files
   but [can't change anything](https://developers.cloudflare.com/r2/api/tokens/#permissions). Set it to expire soon.
3. Save the three values with these commands. Each asks for its value; paste it there and nowhere else. They work at once.

       npx wrangler secret put R2_IMPORT_ACCOUNT_ID         # Account Details on the same page
       npx wrangler secret put R2_IMPORT_ACCESS_KEY_ID      # "Access Key ID"
       npx wrangler secret put R2_IMPORT_SECRET_ACCESS_KEY  # "Secret Access Key", which is shown only once

4. After importing, delete the token in the dashboard, and run `npx wrangler secret delete` with each of the three names.
   To replace the key, make a new token, repeat step 3 and delete the old token.

The key can read every bucket of the account, so it is kept only as Worker secrets and never shown. `src/worker/s3.ts`
signs nothing but GET and HEAD.

**One bucket, without a key.** Uncomment the `IMPORT_BUCKET` line in `wrangler.jsonc`, put in the name of the bucket, and
`"jurisdiction": "eu"` if it was made with one. Then `npm run deploy`. Afterwards, comment it out and deploy again.

Import one small folder first and check the result, then the rest. What is already in the library is not copied again, so
choosing the same folders twice is fine. The buckets are only listed and read, and tests fail if anything else is tried.

- The browser tab does the work and has to stay open. "Stop", a closed tab or a lost connection only pause it: open the
  page again **in the same browser** and continue. In another browser, choose the same folders again.
- Originals are copied inside Cloudflare. The browser still downloads each photo to make the previews and read the
  details, and for a video over 200 MB only the parts it needs.
- Each folder can become an album, named after its path.
- Files the library can't store (RAW files, documents) and files that can't be read are listed with the reason.
  After a few automatic attempts a file counts as failed; "Try the failed ones again" goes over just those.
- Dates come from the file. Without one, the file's own time is used if the copying tool kept it (rclone does), or else
  the day it was put into the bucket. Those are listed too, because they may be wrong.

**Limits:** a photo takes about 7 requests and 20 database writes, so the free plan's 100,000 a day of each are enough
for roughly 5,000 photos. At the limit the import pauses, and **the whole library is unavailable** until 00:00 UTC.
Everything is stored a second time, which counts towards R2 storage.

## Search by content

Workers AI looks at the thumbnail of each photo, and at the still frame of each video, and lists what it sees in English
words. The words are stored in D1 and searched together with names, tags and dates. Searching itself uses no AI.

It is off until you set `CONTENT_SEARCH_PER_DAY` in `wrangler.jsonc` to the most photos the AI may look at per day, and
run `npm run deploy`. New uploads become searchable within about five minutes. Photos that were already there follow,
newest first and up to 5,760 a day, across as many days as the limit needs. Setting it back to 0 stops all AI use; photos
that already have words can still be found.

**Cost:** about $0.07 per 1,000 photos, and at most $0.19 per attempt if every photo used the largest image size and
answer. That is [gemma-4-26b-a4b-it](https://developers.cloudflare.com/workers-ai/platform/pricing/) at $0.10 per million
tokens in and $0.30 out (read on 2026-12-25), for about 450 tokens in and 80 out per photo; 1,250 and 200 at most. The
first 10,000 neurons a day are free, on the free plan too, which is about 1,500 photos a day. Those token counts are
estimates: try a limit of 20 first and compare with the Workers AI page of the Cloudflare dashboard.

Each photo is looked at once. If that fails it is tried twice more, an hour and then a day later, and every attempt counts
towards the limit. When the AI is unavailable for the whole account, photos wait without using up attempts. To retry the
ones that were given up on:

    npx wrangler d1 execute photos --remote --command "UPDATE photo_contents SET attempts = 0 WHERE words IS NULL"

This covers everyone's library, so tell the people you invited. Local development and tests never call the AI.

## How it works

The device does the heavy work (hashing, EXIF, HEIC decoding, thumbnails), so the Worker fits the free plan's
10 ms CPU limit. An upload is: reserve a row → send thumbnail, preview and original → commit. Photos only become
visible at commit, which checks that all three files are in R2. Files over 32 MB go up in parts.

| R2 key | |
|---|---|
| `originals/<id>.<ext>` | Your file, byte for byte |
| `previews/<id>` | Up to 2560 px, metadata removed |
| `thumbs/<id>` | Up to 640 px |

`src/worker/library.ts` owns all photo and album access and filters every query by user; `src/worker/contributors.ts`
owns who may add to an album; `src/worker/auth.ts` owns passkeys, sessions and links; `src/worker/devices.ts` owns
connected apps; `src/worker/sources.ts` reads the places to import from; `src/worker/contents.ts` has the AI describe
photos; `src/worker/similar.ts` groups the ones that look alike. Before upload, `app/web/ingest.ts` prepares files
in a browser and `app/ext/photoflare-native` does everywhere else.

## Similar photos

The device that uploads a photo also works out a 64-bit fingerprint of what it looks like, from the thumbnail
(`src/fingerprint.ts`, and the same in Rust for the apps). Resizing, recompressing, turning grey or a light edit changes
a few bits; photos up to 7 bits apart end up in a group on the Similar photos page. Nothing is removed unless you select
it there, and it then goes to the trash like anything else. "Keep all" hides a group until another photo joins it.

A new photo is looked up through four indexes instead of being compared with the whole library: two fingerprints that
close always share a quarter that differs in one bit at most. Photos from before this existed are compared when someone
opens the page and presses "Compare now", which loads their thumbnails; it carries on where it stopped.

Videos, rotated or clearly cropped copies and nearly blank pictures are not found. Only your own library is looked at, never
what others add to an album.

## Memories

"On this day" goes by the calendar of the device you look at it on and the date the camera wrote down. Photos from 29
February also show up on the 28th in years without one. Files that don't say when they were taken only have the date
they last changed, so they are left out until you set a date in their details. For photos uploaded before the library
kept track of that, it can't tell the difference and shows them.

## Map

Locations come from the file: the EXIF of a photo, or what phones write into a video. Items uploaded before the
library read a type of file can be looked at again with "Look for locations" on the Map page, in a browser. It reads
the originals from storage, about 256 KB for a JPEG, up to 8 MB for a video and all of any other image, and notes each
one, so it can be stopped and carried on.

Only you see locations. Share links don't have them, and can't be searched by place.

The background comes from OpenStreetMap's tile server, through the Worker (`src/worker/tiles.ts`).
OpenStreetMap learns which area is being looked at and the address of your site, but not who is looking, which photos are there or their exact locations. It is
free and needs no key, but it is a volunteer service with [rules](https://operations.osmfoundation.org/policies/tiles/)
and no guarantees. Each tile is one Worker request, some twenty to forty per screen.

To change this, add any of these to `vars` in `wrangler.jsonc`:

| Name | |
|---|---|
| `MAP_TILES` | Another server, like `https://example.com/{z}/{x}/{y}.png`; empty for no background |
| `MAP_ATTRIBUTION` | The credit that server asks for |
| `MAP_CONTACT` | A web or email address to give the server instead of your site's |

## Backups

Trash and D1 Time Travel cover recent mistakes, not account loss. For a real copy:

    rclone sync r2:photos/originals ./backup/originals
    npx wrangler d1 export photos --remote --output backup/photos.sql
