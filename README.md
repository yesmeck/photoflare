# Photoflare

Photoflare is a private photo and video library that you run on your own Cloudflare account. It opens in a web
browser, on a phone or a computer. You can share albums with a link, and give family or friends a library of their own.

It is for people who want their photos in one place that they control, without looking after a server. You set it up
[with a button](#the-easy-way-a-button) or with a few commands. After that, everyone else just opens a web address.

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
- **Give others their own library.** Everyone signs in with a passkey: a fingerprint, face or device PIN. Those who want
  one can use a [password](#passkeys-and-passwords) instead or as well.
- **Back up a phone or computer** with an app. You can [download it](docs/apps.md#downloading) for Android and Linux.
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

### The easy way: a button

You need no terminal, only a [Cloudflare account](https://dash.cloudflare.com/sign-up) and a [GitHub](https://github.com)
account. Set aside half an hour, because step 4 can't wait.

1. **Turn on R2**, Cloudflare's file storage. In the [dashboard](https://dash.cloudflare.com), open Storage & databases → R2 →
   Overview and complete the checkout. Without this, step 2 fails.
2. **Press the button.** Cloudflare asks to connect your GitHub account and shows a page with names. The name of the project
   becomes part of your address, and passkeys only work at that address, so choose one you want to keep. Leave the build and
   deploy commands as they are.

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/yesmeck/photoflare)

3. **Wait for the build.** It compiles the app, which takes about 10 minutes: 7 in a test on a computer like
   Cloudflare's, but not yet timed on Cloudflare itself. You can follow it on the page.
4. **Open your new address right away and create your account.** It looks like `https://photoflare.<your-subdomain>.workers.dev`.
   Enter your name, press **Create account with a passkey** and follow your device. Your empty library opens, and you are its
   admin. If you'd rather have a password, press **Use a password instead**. A passkey is the
   [safer choice](#passkeys-and-passwords).

   **Whoever opens the address first can become the admin**, so don't share it before you did this. For safety it is only possible
   in the first hour after the database was made, near the end of the build. If you were too late, the page says how to open it for
   another hour from the Cloudflare dashboard.
5. **Add a second passkey**, so that losing one device doesn't lock you out: Account → Passkeys → **Add another browser**.

What it makes in your Cloudflare account: a website (a Worker), a bucket for the files and a database, all called `photoflare`
unless you chose other names. In your GitHub account it makes [a copy of this project](#if-you-used-the-button), which holds your
settings and no photos.

**What it costs:** nothing for a small library. Over 10 GB of photos is charged, on the free plan too. See
[Costs and limits](#costs-and-limits). Building uses some of the 3,000 free build minutes you have each month.

If something goes wrong, see [Troubleshooting](#troubleshooting). Your settings work a little differently than in the rest of this
page: see [If you used the button](#if-you-used-the-button).

### With a terminal

This is for people who are comfortable typing commands. You also need it to build the apps for phones and computers.

#### What you need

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

#### Steps

1. **Get the code** and what it depends on.

   ```sh
   git clone https://github.com/yesmeck/photoflare.git
   cd photoflare
   npm ci
   ```

2. **Sign in to Cloudflare.** Your browser opens and asks you to allow access.

   ```sh
   npx wrangler login
   ```

3. **Set everything up.**

   ```sh
   npm run setup
   ```

   This creates a bucket and a database, both called `photos`, builds the app and puts it online. The first build
   downloads the right version of Rust and compiles code, which can take several minutes. If you are asked to apply
   migrations, answer yes: they create the tables in your new database. At the end you see the address of your library:

   ```text
   Your library is online. Open it now and create your account:

     https://photos.<your-subdomain>.workers.dev
   ```

   If your account already has something called `photos`, setup tells you and asks before it uses it. To leave that alone,
   choose another name: `npm run setup -- --name family-photos`. If setup stops halfway, run it again. It continues where
   it was.

4. **Open that address right away** and create your account. Enter your name, press **Create account with a passkey** and
   follow your device. Your empty library opens, and you are its admin. If you'd rather have a password, press **Use a
   password instead**. A passkey is the [safer choice](#passkeys-and-passwords).

   The address is public, so somebody else could get there first. That is why this page only opens in the first hour after
   the database was made, and never again once there is an account. If you were too late, the page says how to open it for
   another hour from the Cloudflare dashboard. Or run `npm run admin-link`, which prints a private link that works once.

   If somebody else did get there first, `npm run admin-link` still lets you in. Remove their passkey or change their
   password on the Account page.

5. **Add a second passkey.** Open Account → Passkeys → **Add another browser** and use the link on your phone or another
   computer. Then losing one device doesn't lock you out.

Next, press **Upload**, or drop some photos or a folder on the page.

Setup wrote your database ID and your address into `settings.jsonc`. Git ignores that file, so updates never touch it. Keep
a copy somewhere safe.

To try Photoflare without a Cloudflare account, do step 1 and then [run it on your computer](#development).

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

**Photos without a date.** Some files don't say when they were taken. Photoflare then uses the date in the file name, such as
`IMG_20190501_123456.jpg`, or else the date the file was last changed. Details say when a date is only such a guess. If there is
nothing to go by, the photo is under "No date" at the end of the library. Set its date in Details to move it to its place.

**Correcting older dates.** Photos you added before this was possible keep the date they have. If some may be wrong,
Account shows **Dates to check**. It lists the date each has now and the one it would get. Untick those that are right, and
press **Change dates**. You can undo this on the same page.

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
someone can't sign in anymore, press **New sign-in link** next to their name and send it to them. You can block people, and then delete them
together with their photos.

**Signing in.** Passkeys and passwords are on the Account page, for each person to manage. See
[Passkeys and passwords](#passkeys-and-passwords).

**Apps.** An installed app can back up the photos on a device and then free up space there. There are no ready-made
downloads; [building and using the apps](docs/apps.md) explains how to make one. The website works without them.

**Browsers.** Photoflare has mostly been tested in Chrome and Chromium.

### Passkeys and passwords

**A passkey is the safer choice.** Nobody can guess it, a fake website can't trick you into giving it away, and there is
nothing to remember. If you use passkeys, you don't have to do anything about passwords.

A password is optional. It is useful in a browser without passkeys or on a computer that isn't yours, and it works at every
address of your library. Add, change or remove one under Account → Password. You choose a username to go with it.

- It needs at least 15 characters, because it is the only thing that protects your photos. Spaces and any letters are
  fine, so a few unrelated words work well. Common passwords are refused. Password managers and pasting work.
- Changing it signs you out in your other browsers. Connected apps stay connected; you can disconnect them on the same page.
- After five wrong passwords in a row, each next try has to wait: a minute at first, an hour at most. That doesn't affect
  passkeys, links, or browsers that signed in with the password before.
- You can't remove your last way to sign in.

**If you forgot your password** or lost your passkey: Photoflare has no email, so it can't send you anything. Use one of these:

1. In a browser where you are still signed in, open Account → **Add another browser**. Open that link where you want to
   sign in, and add a passkey or set a new password there.
2. Ask the admin for a new sign-in link. It works once, for 24 hours.
3. If you are the admin, run `npm run admin-link` in the project folder.

The admin never sees or chooses your password. But a link opens your library for whoever uses it, so the admin could use it
instead of sending it to you. You would notice: setting a password with it signs you out everywhere, and the Account page
marks a passkey or password that came from the admin's link.

## Optional features and settings

Your settings are in `settings.jsonc`, which only exists on your computer. Change them there, then run `npm run deploy`. It
looks like this:

```jsonc
{
  "database_id": "<filled in by setup>",
  "address": "https://photos.example.workers.dev",
  "vars": { "CONTENT_SEARCH_PER_DAY": 0, "MAP_TILES": "" }
}
```

`ADDRESSES` and the three `R2_IMPORT_` values for a key are different: you set them with a command, and they work at once.

| Setting | What it does | When you don't set it |
|---|---|---|
| `CONTENT_SEARCH_PER_DAY` | The most photos Cloudflare's AI may look at per day | `0`, which is off |
| `R2_IMPORT_ACCOUNT_ID`, `R2_IMPORT_ACCESS_KEY_ID`, `R2_IMPORT_SECRET_ACCESS_KEY` | A read-only key, to [import](#importing) from any bucket in the account | Nothing to import from |
| `import_bucket` | One bucket to [import](#importing) from, without a key | Nothing to import from |
| `ADDRESSES` | The [addresses](#using-your-own-domain) your library opens at | Any address of the site works |
| `MAP_TILES` | Another server for the map's background, like `https://example.com/{z}/{x}/{y}.png`. Empty means no background | OpenStreetMap |
| `MAP_ATTRIBUTION` | The credit that map server asks for | "© OpenStreetMap contributors" |
| `MAP_CONTACT` | A web or email address to give the map server | Your site's address |

`CONTENT_SEARCH_PER_DAY` and the `MAP_` settings go inside `vars`, as above. `import_bucket` goes next to it.
[All of `settings.jsonc`](docs/how-it-works.md#settings)

### Search by content

This finds photos by what is in them, in English. It is off by default.

When it is on, Cloudflare's AI service (Workers AI) looks at a small copy of each photo, or a still picture of each video, and
lists what it sees. The words are stored in your database. Searching them uses no AI.

**It covers everyone's library, so tell the people you invited before you turn it on.**

1. In `settings.jsonc`, set `"vars": { "CONTENT_SEARCH_PER_DAY": 20 }`, then run `npm run deploy`.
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

1. In `settings.jsonc`, add the name of the bucket: `"import_bucket": "<name>"`. If the bucket was made with a
   jurisdiction, write `"import_bucket": { "bucket_name": "<name>", "jurisdiction": "eu" }`.
2. Run `npm run deploy`, then [import your photos](#choosing-what-to-import).
3. When you are done, remove that line and deploy again.

#### Choosing what to import

1. In a browser, open Account → **Import photos**.
2. Choose a bucket, then tick one or more folders. Start with one small folder and check the result.
3. Press **Continue**. This only counts what is there; nothing is copied yet.
4. Choose whether to make an album of each folder, and press **Start import**.

Good to know:

- The other buckets are only read. Nothing in them is changed or deleted.
- Keep the tab open. If you stop, close it or lose the connection, open the page again **in the same browser** and continue.
- Choosing the same folder twice is fine. What is already in your library is not copied again.
- RAW files, documents and files that can't be read are listed with the reason. So are photos whose file
  doesn't say when they were taken, with [the date they got](#everyday-use), if any.
- Everything is stored a second time, which counts towards your storage.
- On the free plan, about 5,000 photos fit in a day. At the limit the import pauses, and **the whole library is unavailable
  until 00:00 UTC**.

### Using your own domain

A passkey only works at the address where it was made. A password works at all of them. So when you add a domain, list the old **and** the new address, and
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

3. Open the new address and press "Continue at …". Sign in there and press **Continue**. You come
   back to the new address, where you create a passkey for it. The link for this works once, for 15 minutes.
4. Set `address` in `settings.jsonc` to the new address, so that `npm run admin-link` uses it.

Both addresses open the same library. Before you turn the old one off:

- Everyone needs to have moved. "Other addresses" on the Account page starts the same steps.
- Share links and invitations that use the old address stop working with it.
- Installed apps have to be disconnected and connected again with the new address.

Take care with the list. Nobody can sign in at an address that isn't in it, and passkeys made there stop working. Anyone who
opens the sign-in page can see the list. If the old address is already gone, run `npm run admin-link -- https://photos.example.com` to get in as the admin,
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
| A [downloaded app](docs/apps.md#updates) looks for a new version, when it starts and every 6 hours | A request for the newest release. Nothing about you or your library | GitHub |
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
migrations, answer yes. Downloaded apps [update themselves](docs/apps.md#updates). Apps you built
yourself have to be built again to get new features.

### If you used the button

Cloudflare made a copy of this project in your GitHub account. It has all the files as they were that day, but not their history,
and it doesn't follow this project by itself. Every change in it puts a new version online, after a build of some minutes.

**To be able to update,** add this once:

1. Open [`docs/update-workflow.yml`](docs/update-workflow.yml) and copy all of it.
2. In **your copy** on GitHub, press Add file → Create new file. Type `.github/workflows/update.yml` as the name, paste, and
   press **Commit changes**.

**To update,** open the Actions tab of your copy, choose **Update Photoflare** and press **Run workflow**. It replaces the files
with the newest ones, except `wrangler.jsonc`, which has your names and your database. If you changed other files yourself, those
changes are undone; you find them back in the history of your copy.

**To change a setting,** edit `wrangler.jsonc` in your copy on GitHub. Where this page says `settings.jsonc`, put `vars` there, like
`"vars": { "CONTENT_SEARCH_PER_DAY": 20 },` below the line with `"workers_dev"`. You don't need `npm run deploy`. Leave
`database_id` and the names alone. Values that this page sets with `npx wrangler secret put` can be added in the Cloudflare
dashboard, under Workers & Pages → your project → Settings → Variables and Secrets, with the type **Secret**.

**If you are the admin and can't sign in anymore,** you need a terminal once, with Git, [Node.js](https://nodejs.org) and OpenSSL.
Clone your copy and run this in its folder, with your own address. It prints a link that works once:

```sh
npm ci
npx wrangler login
npm run admin-link -- https://photoflare.<your-subdomain>.workers.dev
```

### Moving your settings

Only needed if you set Photoflare up before `settings.jsonc` existed, when your settings were in `wrangler.jsonc` and
`package.json`. Do this **before** you update. If you already tried and Git reported a conflict, run `git merge --abort` first.

1. Create `settings.jsonc` in the project folder, with your own values from those two files:

   ```jsonc
   {
     "database_id": "<database_id in wrangler.jsonc>",
     "address": "<homepage in package.json>"
   }
   ```

   If you changed `vars` or turned on `IMPORT_BUCKET`, add [those](#optional-features-and-settings) too. For anything else you
   changed in `wrangler.jsonc`, see [all of `settings.jsonc`](docs/how-it-works.md#settings).

2. Put the two files back as they were, and update. This undoes every change you made in them, so do step 1 first.

   ```sh
   git fetch
   git checkout "$(git merge-base HEAD origin/main)" -- wrangler.jsonc package.json
   git commit -m "Move my settings to settings.jsonc"
   git pull --no-rebase
   npm ci
   ```

   "Nothing to commit" is fine.

3. Run `npm run config` and check in `wrangler.json` that `database_id` is yours. Then run `npm run deploy`.

The Rust version is now chosen by itself. If you set it with `rustup override set`, run `rustup override unset`.

## Backups

The trash and [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) help with recent mistakes. They
don't help if you lose the Cloudflare account. For a copy elsewhere, set up [rclone for R2](https://rclone.org/s3/#cloudflare-r2)
with the name `r2`, and run this in the project folder:

```sh
mkdir -p backup
rclone sync r2:photos/originals ./backup/originals
npm run config
npx wrangler d1 export DB --remote --output backup/photos.sql
cp settings.jsonc backup/
```

The `rclone` line downloads your original files. The `wrangler` line saves the database, which holds the albums, tags,
descriptions and file names. If you chose another name than `photos` in setup, use it after `r2:`. The originals are named by ID, and the database says which is which. There is no command that
restores a backup.

`rclone sync` makes the copy match the bucket. A photo you erased from the library is also erased from the copy the next
time.

## Troubleshooting

| What you see | What to do |
|---|---|
| Setup says that you are not signed in | Run `npx wrangler login`, then `npm run setup` again |
| Setup stopped halfway | Run `npm run setup` again. It continues where it was |
| "There is no settings.jsonc" | Run `npm run setup` for a new library. If you already have one, copy your `settings.jsonc` into this folder, or see [Moving your settings](#moving-your-settings) |
| The button stops with an error about R2 | [Turn on R2](#the-easy-way-a-button). Then open Workers & Pages → your project → Deployments and retry the build, or press the button again with other names |
| The button's build failed | Open Workers & Pages → your project → Deployments and look at the end of the build log. A failed download goes away when you press **Retry build**. If it says that a permission for D1 is missing, open your project → Settings → Build, look which API token it uses, and give that token the permission D1 → Edit under My Profile → API Tokens. Then retry |
| After the button, your new library asks you to sign in | Somebody else created the account first. While it is empty, the simplest is to delete the Worker, the bucket and the database in the Cloudflare dashboard, and the copy on GitHub, and to press the button again. Then create your account right away |
| `can't find crate for std` while building | Another Rust is used than the one from rustup. `which cargo` should show the one in `~/.cargo/bin`, not one from your system |
| An error about `clang`, `llvm-ar`, `zstd-sys` or `wayland` while building | Install the build tools listed under [What you need](#what-you-need) |
| The passkey isn't accepted | It only works at the address where it was made. See [Using your own domain](#using-your-own-domain) |
| You lost every passkey or forgot your password | As the admin, run `npm run admin-link` and open the link it prints. Everyone else asks the admin for a new sign-in link. [More ways](#passkeys-and-passwords) |
| "Too many wrong passwords" | Wait as long as it says, or use a passkey or a link |
| "Finish setting up" instead of a page to create your account | The first hour is over. The page says how to open it again |
| "This link has expired or was already used" | Links work once. Make a new one |
| The library fails for everyone, after a lot of uploading | A daily free limit was probably reached. It works again at 00:00 UTC |
| "This file type isn't supported" | See the file types under [Everyday use](#everyday-use) |
| A video has a plain gray picture | Your browser couldn't read that kind of video when you uploaded it. The original is stored and can be downloaded |
| Old photos show up among new ones | Their files don't say when they were taken. Open Account → **Check dates** |
| A photo is missing from Memories or the map | Its file has no date or no location. You can set the date in Details |
| The map has no background | The map server didn't answer, or it blocked your site. Your photos still show. You can choose another with `MAP_TILES` |
| The page says that the app could not be loaded | Reload it |

## Development

Do step 1 of [Getting started](#steps). You don't need a Cloudflare account. Then start the app:

```sh
npm run dev
```

It runs at http://localhost:5173, with its own local storage and database. Create your account there. If the database is
more than an hour old, get a link in a second terminal instead:

```sh
npm run admin-link -- --local
```

| Command | |
|---|---|
| `npm run dev` | Builds the app and serves it on your computer |
| `npm run build` | Builds the app for browsers into `dist/` |
| `npm test` | Tests of the server, in the Workers runtime, and of the setup |
| `npm run typecheck` | Type checks of the server and the app |
| `cd app && nsh test` | Tests of the app and its Rust code |
| `npm run setup` | The first deploy: creates the bucket and the database |
| `npm run config` | Writes `wrangler.json`, from `wrangler.base.jsonc` and your `settings.jsonc`. Most other commands do this too |
| `npm run deploy` | Every later deploy: builds, updates the database, deploys |
| `npm run admin-link` | Prints a one-time link into the admin account, to add a passkey or set a new password |
| `npm run release` | For the maintainer: [publishes new versions of the apps](docs/releasing.md) |

Local development and tests never call the AI.

- [How it works](docs/how-it-works.md): uploads, storage, sign-in, and the rules behind each feature
- [Building and using the apps](docs/apps.md): Android, iOS, Linux, macOS and Windows
- [Releasing the apps](docs/releasing.md): versions, signing keys, and updates for a fork
