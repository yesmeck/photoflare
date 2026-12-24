# How it works

For people who work on Photoflare, or who want to know exactly what it does. To set it up, see the [README](../README.md).

Photoflare is one Cloudflare Worker (`src/worker/`), one R2 bucket for the files and one D1 database for everything else. The app
in `app/` is written once, with [NSH](https://nsh.dev), and runs in browsers, on phones and on computers. `npm run build` puts
the browser version in `dist/`, which the Worker serves.

The Worker, the bucket and the database are still called `photos`, the project's first name. Passkeys belong to the address, and
the `workers.dev` address contains the Worker's name, so renaming the Worker would lock everyone out.

## Where things are

| File | What it is responsible for |
|---|---|
| `src/worker/library.ts` | All access to photos and albums. Every query filters by user |
| `src/worker/contributors.ts` | Who may add to an album |
| `src/worker/auth.ts` | Passkeys, sessions and one-time links |
| `src/worker/addresses.ts` | The addresses the library opens at |
| `src/worker/devices.ts` | Connected apps |
| `src/worker/people.ts` | Accounts, and what the admin sees of them |
| `src/worker/sources.ts` | Reading the places to import from |
| `src/worker/s3.ts` | Signing requests to other buckets with the import key |
| `src/worker/contents.ts` | Having the AI describe photos |
| `src/worker/similar.ts` | Grouping photos that look alike |
| `src/worker/tiles.ts` | The background of the map |
| `app/web/ingest.ts` | Preparing files for upload in a browser |
| `app/ext/photoflare-native` | The same in the installed apps, in Rust |
| `migrations/` | The database, step by step |

## Settings

`wrangler.base.jsonc` is what every installation has in common. `settings.jsonc` is yours, and Git ignores it.
`scripts/config.mjs` puts the two together in `wrangler.jsonc`, which is also ignored and is the file that Wrangler reads. The
npm commands do this by themselves. Before you run `npx wrangler` yourself after changing a setting, run `npm run config`.

| In `settings.jsonc` | |
|---|---|
| `database_id` | The D1 database. The only one a deploy can't do without |
| `address` | Where the site is, for the links of `npm run admin-link` |
| `name` | Another name than `photos` for the Worker, the bucket and the database. Changing it later points the site at other ones |
| `account_id` | The Cloudflare account, if you can use several |
| `vars` | Added to the shared `vars` |
| `import_bucket` | A bucket to import from: its name, or `{ "bucket_name": "…", "jurisdiction": "eu" }` |
| `wrangler` | Any other [Wrangler setting](https://developers.cloudflare.com/workers/wrangler/configuration/), such as `{ "routes": […] }`. Each replaces the shared one of that name completely |

Anything that touches the live site stops when `settings.jsonc` or its `database_id` is missing. `npx wrangler deploy` checks
that too, and that `wrangler.jsonc` is up to date. Local development works without settings. The tests and the type check read
only `wrangler.base.jsonc`, so your settings can't change their result.

## Uploads and storage

The device does the heavy work: hashing, reading EXIF, decoding HEIC and making thumbnails. That way the Worker fits the free
plan's limit of 10 ms of CPU time.

An upload reserves a row, sends the thumbnail, the preview and the original, and then commits. A photo only becomes visible at the
commit, which checks that all three files are in R2. Files over 32 MB go up in parts.

| R2 key | |
|---|---|
| `originals/<id>.<ext>` | The file, byte for byte |
| `previews/<id>` | Up to 2560 px, metadata removed |
| `thumbs/<id>` | Up to 640 px, metadata removed |

Exact duplicates are found by the SHA-256 of the file. In a browser, a file over 200 MB is recognized by its size, its first 8 MB
and its last 8 MB instead.

A daily job erases what has been in the trash for 30 days, uploads that were abandoned, and expired sessions and links.

## Signing in and one-time links

There are no passwords. A browser session lasts 90 days. Sessions and one-time links are stored only as hashes.

| Link | Works once, for |
|---|---|
| Invitation to the library, or to an album | 7 days |
| Adding a browser, "New sign-in link", `npm run admin-link` | 24 hours |
| Moving to another address | 15 minutes |
| The code that connects an app | 5 minutes |

Blocking someone signs them out, pauses their share links and hides what they added to other people's albums. Nothing is deleted.
A blocked person can be unblocked, or deleted along with their files.

An app connects through the browser: it opens the site, the person approves it there, and the app gets a token of its own.

### Addresses

Without `ADDRESSES`, passkeys can be made and used at any address of the Worker. With it, only at the listed ones. It is a secret
and not a variable, so the domain isn't in the repository and deploys don't remove it. If the value isn't valid, nobody can sign
in until it is corrected.

If you turn the `workers.dev` address off in the dashboard, the next `wrangler deploy`
[turns it back on](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/). Adding `routes` to
[`wrangler`](#settings) without `"workers_dev": true` turns it off.

## Albums several people add to

There is no list of accounts to pick from when inviting someone, so nobody learns who else has one.

| | Owner | Contributor |
|---|---|---|
| Look at everything in the album, and at who adds to it | yes | yes |
| Add photos from their own library | yes | yes |
| Take photos out of the album | any | their own |
| Rename, delete or share the album, invite and remove people | yes | no |

A photo stays in the library of the person who added it, counts towards their storage, and only they can edit or delete it.
Everyone else, including the album's owner, sees what a share link shows: resized copies, the date and the description. They also
see who added it. They don't get the original, file name, location, camera, tags or favorite, and can't search for them. The photo
never shows up on their map or in their memories. A share link on the album shows contributors' photos too.

When a contributor leaves or is removed, the photos they added leave the album with them and stay in their library. Coming back
takes a new link and starts empty. Copies that a browser already loaded can stay in its cache for up to an hour.

## Memories

"On this day" goes by the calendar of the device you look at it on, and by the date the camera wrote down. Photos from 29 February
also show up on the 28th in years without one.

Files that don't say when they were taken only have the date they last changed. They are left out until someone sets a date in
their details. For photos uploaded before the library kept track of that, it can't tell the difference and shows them.

## Map

Locations come from the file: the EXIF of a photo, or what phones write into a video.

"Look for locations" goes over items that were uploaded before the library could read their type of file. It runs in a browser and
reads the originals from storage: about 256 KB of a JPEG, up to 8 MB of a video, and all of any other image. Each one is noted, so
it can be stopped and carried on.

Share links have no locations and can't be searched by place.

The background goes through the Worker, so the map server doesn't learn who is looking. It gets the tile numbers and, as
[OpenStreetMap's policy](https://operations.osmfoundation.org/policies/tiles/) asks, the address of the site. Tiles are kept by
Cloudflare and by browsers for at least a week.

## Similar photos

The device that uploads a photo also works out a 64-bit fingerprint of what its thumbnail looks like (`src/fingerprint.ts`, and
the same in Rust for the apps). Resizing, compressing, turning gray or a light edit changes only a few bits. Photos up to 7 bits
apart end up in a group. "Keep all" hides a group until another photo joins it.

A new photo is looked up through four indexes instead of being compared with the whole library: two fingerprints that close always
share a quarter that differs in one bit at most.

Photos from before this existed are compared when someone presses "Compare now", which loads their thumbnails. It carries on where
it stopped. Videos, rotated or clearly cropped copies and nearly blank pictures are not found. Only your own library is looked at,
never what others add to an album.

## Search by content

A job runs every five minutes. It sends up to 20 waiting thumbnails to
[gemma-4-26b-a4b-it](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/) and stores the English words it
answers with in D1. Search matches them as whole words, with simple plurals, together with names, tags and dates.

Each photo is looked at once. If that fails it is tried twice more, an hour and then a day later. Every attempt counts towards
`CONTENT_SEARCH_PER_DAY`. When the AI is unavailable for the whole account, photos wait without using up attempts. To retry the
ones that were given up on:

```sh
npx wrangler d1 execute DB --remote --command "UPDATE photo_contents SET attempts = 0 WHERE words IS NULL"
```

**The cost estimate.** The model costs $0.10 per million tokens in and $0.30 per million out (read on 25 December 2026). At about
450 tokens in and 80 out per photo, that is $0.07 per 1,000 photos. If every photo used the largest image size and the longest
answer, 1,250 in and 200 out, it would be $0.19 per 1,000 attempts. The first 10,000 neurons a day are free, which is about 1,500 photos.
The token counts are estimates and were not measured with the real model, so start with a low limit and compare.

## Importing

`src/worker/sources.ts` lists and reads the other buckets, and never changes them. Tests fail if anything else is tried. A bucket is
reached through the `IMPORT_BUCKET` binding, or with a key through `src/worker/s3.ts`, which signs nothing but GET and HEAD requests to
this account's R2. With a key, buckets of every jurisdiction are listed.

- The library's own bucket is left out and refused. The Worker isn't told its name, so it recognizes the bucket by one of the
  library's files. While the library is empty, it can't.
- The browser downloads each photo to make the previews and read the details, and for a video over 200 MB only the parts it needs.
  The original is copied inside Cloudflare.
- Progress is kept in the browser. In another browser, choose the same folders again.
- An album made from a folder is named after its path.
- After a few automatic attempts a file counts as failed. "Try the failed ones again" goes over just those.
- A photo whose file has no date gets the file's own time, if the tool that copied it there kept it (rclone does). Otherwise it gets
  the day it was put into the bucket.
- A photo takes about 7 requests and 20 database writes. The free plan's 100,000 a day of each are enough for roughly 5,000 photos.
