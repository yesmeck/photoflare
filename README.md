# Photoflare

Photoflare is a private photo and video library that you run on your own Cloudflare account. It opens in a web
browser, on a phone or a computer. You can share albums with a link, and give family or friends a library of their own.

It is for people who want their photos in one place that they control, without looking after a server. You need to be
comfortable typing a few commands to set it up. After that, everyone else just opens a web address.

![The library on a computer: a strip of photos from this day in earlier years, and below it photos of beaches and the sea, grouped by day](docs/images/library.webp)

**On this page:** [What you can do](#what-you-can-do) · [Screenshots](#screenshots) ·
[Getting started](#getting-started) · [Everyday use](#everyday-use) ·
[Optional features and settings](#optional-features-and-settings) · [Privacy](#privacy) ·
[Costs and limits](#costs-and-limits) · [Updating](#updating) · [Backups](#backups) ·
[Troubleshooting](#troubleshooting) · [Development](#development)

## What you can do

- **Keep the originals.** Upload photos, videos and whole folders. Files are stored exactly as they are, and a file you
  already have is not stored twice.
- **Find things again.** Browse by date, search, and use tags, favorites and albums.
- **Look back.** See what you photographed on today's date in earlier years.
- **See photos on a map**, if the camera saved where they were taken.
- **Share an album** with a link. Visitors need no account and never get your originals.
- **Collect photos together.** Let other people add to one of your albums.
- **Clean up.** Find photos that look alike and choose which to keep.
- **Give others their own library.** Everyone signs in with a passkey: a fingerprint, face or device PIN instead of a
  password.
- **Back up a phone or computer** with an app that you [build yourself](docs/apps.md).
- **Search by what is in a photo**, such as "beach" or "receipt". This is [off unless you turn it on](#search-by-content),
  because it can cost money.
- **Import photos** from [other storage buckets](#importing) in your Cloudflare account.

## Screenshots

On a phone: the library, one photo, and a shared album as visitors see it.

<p>
  <img src="docs/images/phone-library.webp" width="250" alt="The library on a phone, with photos from this day in earlier years at the top and tabs for Library, Albums and Account at the bottom">
  <img src="docs/images/phone-photo.webp" width="250" alt="A photo of a mountain lake filling a phone screen, with buttons to favorite, add to an album, download, show details and delete">
  <img src="docs/images/phone-shared-album.webp" width="250" alt="A shared album called By the sea on a phone, with photos grouped by day and no buttons for changing anything">
</p>

The map groups photos that were taken close together:

![A map of Europe with small photos on it; numbers show how many were taken in each place](docs/images/map.webp)

Similar photos are shown side by side, with their size:

![The Similar photos page: three copies of the same cat photo in different sizes, with buttons to select the smaller ones or keep all](docs/images/similar-photos.webp)

The pictures are public domain photos from [these sources](docs/images/README.md).

## Getting started

### What you need

- A [Cloudflare account](https://dash.cloudflare.com/sign-up) with **R2** turned on. R2 is Cloudflare's file storage. In
  the dashboard, open Storage & databases → R2 → Overview and complete the checkout. It includes a
  [free amount](#costs-and-limits) every month.
- A computer with macOS or Linux. The setup scripts need Bash, Git and OpenSSL.
- [Node.js](https://nodejs.org) 22.19 or newer. An LTS version is the safest choice.
- [Rust, installed with rustup](https://rustup.rs). Parts of the app are compiled on your computer, which also takes
  these tools:

  - **Ubuntu or Debian** (Ubuntu 24.04 or newer):

    ```sh
    sudo apt install build-essential clang llvm pkg-config libwayland-dev
    ```

  - **macOS**, with [Homebrew](https://brew.sh). Type the two `export` lines again in every new terminal you build from:

    ```sh
    xcode-select --install
    brew install llvm
    export CC_wasm32_unknown_unknown="$(brew --prefix llvm)/bin/clang"
    export AR_wasm32_unknown_unknown="$(brew --prefix llvm)/bin/llvm-ar"
    ```

- NSH 0.9, the [toolkit the app is built with](https://nsh.dev/versions/v0.9.0/docs/installation):

  ```sh
  curl -fsSL https://nsh.dev/install.sh | NSH_VERSION=v0.9.0 sh
  ```

  `nsh --version` should then print `nsh 0.9.0`. If the command isn't found, add `~/.local/bin` to your `PATH`.

Photoflare names its storage bucket and its database `photos`. If your account already has a bucket or a D1 database with
that name, setup would use it, so check first.

### Steps

1. **Get the code** and what it depends on.

   ```sh
   git clone https://github.com/yesmeck/photoflare.git
   cd photoflare
   npm ci
   ```

2. **Choose the Rust version** for this folder.

   ```sh
   rustup toolchain install 1.100.1 --profile minimal --target wasm32-unknown-unknown
   rustup override set 1.100.1
   ```

3. **Clear the database ID.** The one in `wrangler.jsonc` belongs to another library, and setup won't start until it is
   replaced with zeros. Setup then fills in your own.

   ```sh
   sed -i.bak 's/"database_id": "[^"]*"/"database_id": "00000000-0000-0000-0000-000000000000"/' wrangler.jsonc
   rm wrangler.jsonc.bak
   ```

4. **Sign in to Cloudflare.** Your browser opens and asks you to allow access.

   ```sh
   npx wrangler login
   ```

5. **Set everything up.**

   ```sh
   npm run setup
   ```

   This creates the bucket and the database, builds the app and puts it online. The first build compiles Rust code and
   can take several minutes. If you are asked to apply migrations, answer yes: they create the tables in your new
   database. At the end you see an address and a link:

   ```text
   Open this within 24 hours, on the device you want to sign in with. It works once:
   https://photos.<your-subdomain>.workers.dev/join/…
   ```

6. **Open that link.** You see "Welcome to Photoflare". Enter your name, press **Create passkey** and follow your device.
   Your empty library opens, and you are its admin.

7. **Save your settings**, so that [updating](#updating) goes smoothly. Setup wrote your database ID and your address into
   two files.

   ```sh
   git commit -am "My settings"
   ```

8. **Add a second passkey.** Open Account → Passkeys → **Add another browser** and use the link on your phone or another
   computer. Then losing one device doesn't lock you out.

Next, press **Upload**, or drop some photos or a folder on the page.

To try Photoflare without a Cloudflare account, do steps 1 and 2 and then [run it on your computer](#development).

## Everyday use

**Adding photos.** Press Upload, or drag files and folders onto the page. Keep the page open until it says they were
added. Photoflare takes JPEG, PNG, WebP, GIF, AVIF, HEIC, MP4, MOV and WebM files. It does not take RAW files.

**Finding photos.** Jump through the years with the timeline on the right, or with the calendar button on a phone. Search
looks at file names, descriptions, tags, cameras and dates such as `2024-05`. On a phone, favorites, videos, memories, the
map, similar photos and the trash are on the Albums page.

**Looking at a photo.** Details show the date, camera, lens and place. You can change the date and add a description and
tags. On a keyboard, the arrow keys move between photos, F marks a favorite, I opens the details, Delete moves the photo to
the trash and Esc closes it.

**Memories.** The library opens with "On this day" when you have photos from today's date in earlier years. Photos whose file
doesn't say when they were taken are left out until you set their date in Details.

**Map.** Photos appear here by themselves if the camera saved a location. If the page offers "Look for locations", some
older items were never checked. Press it in a browser to read their files again.

**Sharing an album.** Open the album, press **Share**, and send the link. Anyone who has the link can look at the album.
Visitors get smaller copies without location or camera data, and a still picture in place of each video. Press **Shared**
and then **Stop sharing** to end it.

**Adding to an album together.** Open the album, press **People** and invite someone. The link works once, for 7 days, and
they need an account in your library. They can add their own photos and take those out again. Each photo stays in the library
of the person who added it. The others see smaller copies with the date and description, but no location, file name or tags.
[Who can do what](docs/how-it-works.md#albums-several-people-add-to)

**Similar photos.** This page groups copies that were resized, compressed or lightly edited. "Select smaller" picks all but
the largest one. Nothing is removed until you move it to the trash yourself, and "Keep all" hides the group. If the page
says that some photos were not compared yet, press "Compare now". It does not find videos, rotated photos or clearly
cropped ones.

**Trash.** Deleted items stay in the trash for 30 days and are then erased.

**Inviting people.** As the admin, open Account → People → **Invite someone**. The link works once, for 7 days, and gives
them a private library. There is no public sign-up. You see how much people store, but the app doesn't show you what. If
someone loses their passkey, press **New sign-in link** next to their name. You can block people, and then delete them
together with their photos.

**Apps.** An installed app can back up the photos on a device and then free up space there. There are no ready-made
downloads; [building and using the apps](docs/apps.md) explains how to make one. The website works without them.

**Browsers.** Photoflare has mostly been tested in Chrome and Chromium.

## Optional features and settings

You change these in `wrangler.jsonc`, and they take effect with `npm run deploy`. `ADDRESSES` and
the three `R2_IMPORT_` values for a key are different: you set them with a command, and they work at once.

| Setting | What it does | When you don't set it |
|---|---|---|
| `CONTENT_SEARCH_PER_DAY` | The most photos Cloudflare's AI may look at per day | `0`, which is off |
| `R2_IMPORT_ACCOUNT_ID`, `R2_IMPORT_ACCESS_KEY_ID`, `R2_IMPORT_SECRET_ACCESS_KEY` | A read-only key, to [import](#importing) from any bucket in the account | Nothing to import from |
| `IMPORT_BUCKET` | One bucket to [import](#importing) from, without a key | Nothing to import from |
| `ADDRESSES` | The [addresses](#using-your-own-domain) your library opens at | Any address of the site works |
| `MAP_TILES` | Another server for the map's background, like `https://example.com/{z}/{x}/{y}.png`. Empty means no background | OpenStreetMap |
| `MAP_ATTRIBUTION` | The credit that map server asks for | "© OpenStreetMap contributors" |
| `MAP_CONTACT` | A web or email address to give the map server | Your site's address |

`CONTENT_SEARCH_PER_DAY` and the `MAP_` settings go inside `vars`, for example:

```jsonc
"vars": { "CONTENT_SEARCH_PER_DAY": 0, "MAP_TILES": "" },
```

### Search by content

This finds photos by what is in them, in English. It is off by default.

When it is on, Cloudflare's AI service (Workers AI) looks at a small copy of each photo, or a still picture of each video, and
lists what it sees. The words are stored in your database. Searching them uses no AI.

**It covers everyone's library, so tell the people you invited before you turn it on.**

1. In `wrangler.jsonc`, set `CONTENT_SEARCH_PER_DAY` to `20`, then run `npm run deploy`.
2. Wait about ten minutes and search for something you know is in a recent photo.
3. Compare the use shown on the Workers AI page of the Cloudflare dashboard with the estimate below. Then raise the limit.

New photos can be found within about five minutes. Older ones follow, newest first, up to 5,760 a day. To stop all use of
the AI, set the number back to `0` and deploy. Words that were already stored still work.

**Cost:** about $0.07 per 1,000 photos. This is an estimate, based on
[Cloudflare's prices](https://developers.cloudflare.com/workers-ai/platform/pricing/) on 25 December 2026. The free daily
allowance covers about 1,500 photos. On the free plan the AI stops there; on the paid plan you pay for what goes over it.
[How the estimate was made, and what happens when a photo fails](docs/how-it-works.md#search-by-content)

### Importing

The admin can copy photos and videos from other R2 buckets **in the same Cloudflare account** into their own library. This is
off until you set up one of the two ways below.

#### All your buckets, with a read-only key

You can then choose any bucket on the import page. **The key can read every bucket in your Cloudflare account**, not only the
ones with photos, so make it expire soon and remove it when you are done. It can't change or delete anything.

1. **Create the key.** In the Cloudflare dashboard, open R2 object storage. Under Account Details, press **Manage** next to API
   Tokens, then **Create Account API token**. Choose the permission **Admin Read only** and a short time until it expires.
   The other read-only permission can't list your buckets. Keep the page with the result open, because the secret is shown
   only once.
2. **Save it.** Run these commands one at a time. Each asks for a value; paste it there and nowhere else.

   ```sh
   npx wrangler secret put R2_IMPORT_ACCOUNT_ID
   npx wrangler secret put R2_IMPORT_ACCESS_KEY_ID
   npx wrangler secret put R2_IMPORT_SECRET_ACCESS_KEY
   ```

   | Name | Value |
   |---|---|
   | `R2_IMPORT_ACCOUNT_ID` | The account ID, under Account Details |
   | `R2_IMPORT_ACCESS_KEY_ID` | "Access Key ID" |
   | `R2_IMPORT_SECRET_ACCESS_KEY` | "Secret Access Key" |

   They work at once, without a deploy. Cloudflare keeps them as secrets of your site, and the app never shows them.
3. **[Import your photos](#choosing-what-to-import).**
4. **Remove the key.** Delete the token in the dashboard, on the page where you made it. Then run:

   ```sh
   npx wrangler secret delete R2_IMPORT_ACCOUNT_ID
   npx wrangler secret delete R2_IMPORT_ACCESS_KEY_ID
   npx wrangler secret delete R2_IMPORT_SECRET_ACCESS_KEY
   ```

To replace a key, create a new one, save it as in step 2, and delete the old token.

#### One bucket, without a key

1. In `wrangler.jsonc`, remove the `//` in front of the `IMPORT_BUCKET` line and fill in the name of the bucket. If the
   bucket was made with a jurisdiction, add that too: `"jurisdiction": "eu"`.
2. Run `npm run deploy`, then [import your photos](#choosing-what-to-import).
3. When you are done, put the `//` back and deploy again.

#### Choosing what to import

1. In a browser, open Account → **Import photos**.
2. Choose a bucket, then tick one or more folders. Start with one small folder and check the result.
3. Press **Continue**. This only counts what is there; nothing is copied yet.
4. Choose whether to make an album of each folder, and press **Start import**.

Good to know:

- The other buckets are only read. Nothing in them is changed or deleted.
- Keep the tab open. If you stop, close it or lose the connection, open the page again **in the same browser** and continue.
- Choosing the same folder twice is fine. What is already in your library is not copied again.
- RAW files, documents and files that can't be read are listed with the reason. So are photos whose date may be wrong,
  because the file didn't say when it was taken.
- Everything is stored a second time, which counts towards your storage.
- On the free plan, about 5,000 photos fit in a day. At the limit the import pauses, and **the whole library is unavailable
  until 00:00 UTC**.

### Using your own domain

A passkey only works at the address where it was made. So when you add a domain, list the old **and** the new address, and
people can move without losing access.

1. In the Cloudflare dashboard, open Workers & Pages → `photos` → Settings → Domains & Routes → Add → Custom Domain. The domain
   has to be [active in your Cloudflare account](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).
2. Run this command:

   ```sh
   npx wrangler secret put ADDRESSES
   ```

   When it asks for the value, enter every address you use, separated by commas:

   ```text
   https://photos.example.com, https://photos.example.workers.dev
   ```

3. Open the new address and press "Continue at …". Sign in there with the passkey you have and press **Continue**. You come
   back to the new address, where you create a passkey for it. The link for this works once, for 15 minutes.
4. Set `homepage` in `package.json` to the new address, so that `npm run admin-link` uses it.

Both addresses open the same library. Before you turn the old one off:

- Everyone needs to have moved. "Other addresses" on the Account page starts the same steps.
- Share links and invitations that use the old address stop working with it.
- Installed apps have to be disconnected and connected again with the new address.

Take care with the list. Passkeys made at an address that isn't in it stop working, and anyone who opens the sign-in page can
see it. If the old address is already gone, run `npm run admin-link -- https://photos.example.com` to get in as the admin,
and use "New sign-in link" under People for everyone else.

## Privacy

Your photos, and what Photoflare knows about them, are stored in your own Cloudflare account. The website only loads files
from its own address, so there are no trackers or ads.

**Who can see what**

- People can't see each other's libraries in the app. The admin sees names and how much is stored.
- Anyone with access to your Cloudflare account can open the files and the database directly. Tell the people you invite.
- A share link works for anyone who has it, until you stop sharing.
- Locations are shown only to the owner of a photo. The original file keeps its location and camera data, and only its
  owner can download it.
- While an [import key](#importing) is set up, the admin can see the names of all R2 buckets in the account and copy photos and
  videos from them.

**What is sent elsewhere, and when**

| When | What is sent | To whom |
|---|---|---|
| Someone opens the map | Which area is shown, and the address of your site. Not who is looking, and not your photos or their exact locations | OpenStreetMap, or the server in `MAP_TILES` |
| Someone presses the place in a photo's details | The exact location of that photo, straight from their browser | openstreetmap.org |
| Search by content is on | A small copy of each photo and a still of each video, without location or camera data | Cloudflare's AI service |

For no map background at all, set `MAP_TILES` to `""`. Your photos still show on the empty map.

## Costs and limits

A small library can run on Cloudflare's free plan. These are the parts that may cost money. Prices were read on 25 December
2026; check the links for current ones.

| | Free | Beyond that |
|---|---|---|
| [Storage (R2)](https://developers.cloudflare.com/r2/pricing/) | 10 GB | $0.0185 per GB each month, so about $1.70 a month for 100 GB. Accounts that started R2 before 2027 pay $0.015 until 15 March 2027 |
| [Requests (Workers)](https://developers.cloudflare.com/workers/platform/pricing/) | 100,000 a day | The paid plan, from $5 a month |
| [Database (D1)](https://developers.cloudflare.com/d1/platform/pricing/) | 100,000 rows written and 5 million read a day | The paid plan |
| [Search by content](#search-by-content) | Off. About 1,500 photos a day when on | About $0.07 per 1,000 photos, on the paid plan |

- Going over 10 GB of storage is charged on either plan. The free plan doesn't stop you.
- Viewing and downloading photos adds no traffic charge.
- A new photo takes about 7 requests and 20 database writes. So on the free plan you can add **about 5,000 photos a day**.
- When a daily free limit is reached, the library stops working until 00:00 UTC.
- The map uses about 20 to 40 requests per screen. OpenStreetMap's server is free, but it is run by volunteers,
  has [rules](https://operations.osmfoundation.org/policies/tiles/) and comes with no guarantee.

## Updating

```sh
git pull --no-rebase
npm ci
npm run deploy
```

`npm run deploy` builds the app, updates the database and puts the new version online. If you are asked to apply
migrations, answer yes. If Git says that your changes would be overwritten, save them first with
`git commit -am "My settings"`. Installed apps have to be built again to get new features.

## Backups

The trash and [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) help with recent mistakes. They
don't help if you lose the Cloudflare account. For a copy elsewhere, set up [rclone for R2](https://rclone.org/s3/#cloudflare-r2)
with the name `r2`, and run this in the project folder:

```sh
mkdir -p backup
rclone sync r2:photos/originals ./backup/originals
npx wrangler d1 export photos --remote --output backup/photos.sql
```

The `rclone` line downloads your original files. The `wrangler` line saves the database, which holds the albums, tags,
descriptions and file names. The originals are named by ID, and the database says which is which. There is no command that
restores a backup.

`rclone sync` makes the copy match the bucket. A photo you erased from the library is also erased from the copy the next
time.

## Troubleshooting

| What you see | What to do |
|---|---|
| "Already set up" the first time you run setup | Do step 3 of [Getting started](#steps): replace the database ID with zeros |
| Setup stops with an error about signing in | Run `npx wrangler login`, then `npm run setup` again |
| Setup stopped later, and now says "Already set up" | Run `npm run deploy`. Put the address it prints into `homepage` in `package.json`, then run `npm run admin-link` |
| `can't find crate for std` while building | Rust lacks the web target. Repeat step 2. If it stays, check that `which cargo` shows the one in `~/.cargo/bin`, not one from your system |
| An error about `clang`, `llvm-ar`, `zstd-sys` or `wayland` while building | Install the build tools listed under [What you need](#what-you-need) |
| The passkey isn't accepted | It only works at the address where it was made. See [Using your own domain](#using-your-own-domain) |
| You lost every passkey | As the admin, run `npm run admin-link` and open the link it prints. Everyone else asks the admin for a new sign-in link |
| "This link has expired or was already used" | Links work once. Make a new one |
| The library fails for everyone, after a lot of uploading | A daily free limit was probably reached. It works again at 00:00 UTC |
| "This file type isn't supported" | See the file types under [Everyday use](#everyday-use) |
| A video has a plain gray picture | Your browser couldn't read that kind of video when you uploaded it. The original is stored and can be downloaded |
| A photo is missing from Memories or the map | Its file has no date or no location. You can set the date in Details |
| The map has no background | The map server didn't answer, or it blocked your site. Your photos still show. You can choose another with `MAP_TILES` |
| The page says that the app could not be loaded | Reload it |

## Development

Do steps 1 and 2 of [Getting started](#steps). You don't need a Cloudflare account. Then start the app:

```sh
npm run dev
```

It runs at http://localhost:5173, with its own local storage and database. In a second terminal, get a link to sign in with:

```sh
npm run admin-link -- --local
```

| Command | |
|---|---|
| `npm run dev` | Builds the app and serves it on your computer |
| `npm run build` | Builds the app for browsers into `dist/` |
| `npm test` | Tests of the server, in the Workers runtime |
| `npm run typecheck` | Type checks of the server and the app |
| `cd app && nsh test` | Tests of the app and its Rust code |
| `npm run setup` | The first deploy: creates the bucket and the database |
| `npm run deploy` | Every later deploy: builds, updates the database, deploys |
| `npm run admin-link` | Prints a one-time link that adds a passkey to the admin account |

Local development and tests never call the AI.

- [How it works](docs/how-it-works.md): uploads, storage, sign-in, and the rules behind each feature
- [Building and using the apps](docs/apps.md): Android, iOS, Linux, macOS and Windows
