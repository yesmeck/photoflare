// Setup, settings and the refusals of a deploy, in a copy of the project with a stand-in for Wrangler. Nothing leaves this computer.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));
const ID = "5a5a5a5a-1111-4222-8333-444444444444";
const THEIRS = "77777777-1111-4222-8333-444444444444";
const ANA = { id: "0123456789abcdef0123456789abcdef", name: "Ana" };
const copies = [];
after(() => { for (const dir of copies) rmSync(dir, { recursive: true }); });

/** A fresh clone, and an account with these things in it. */
function clone(account = {}) {
  const dir = mkdtempSync(join(tmpdir(), "photoflare-"));
  copies.push(dir);
  for (const name of ["package.json", "wrangler.base.jsonc", "wrangler.jsonc"]) copyFileSync(join(root, name), join(dir, name));
  cpSync(join(root, "scripts"), join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "scripts/build-web.sh"), "echo build >>calls.txt\n");
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
  symlinkSync(join(root, "node_modules/jsonc-parser"), join(dir, "node_modules/jsonc-parser"));
  copyFileSync(join(root, "scripts/fake-wrangler.mjs"), join(dir, "node_modules/.bin/wrangler"));
  chmodSync(join(dir, "node_modules/.bin/wrangler"), 0o755);
  const at = (name) => join(dir, name);
  const read = (name) => readFileSync(at(name), "utf8");
  const json = (name) => JSON.parse(read(name).replace(/^\/\/.*\n/gm, ""));
  const change = (values) => writeFileSync(at("account.json"), JSON.stringify({ ...(existsSync(at("account.json")) ? json("account.json") : {}), ...values }));
  change({ accounts: [ANA], workers: [], buckets: [], databases: [], ...account });
  const run = (command, env = {}) => {
    writeFileSync(at("calls.txt"), "");
    const child = spawn("bash", ["-c", command], {
      cwd: dir, stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, HOME: dir, npm_config_update_notifier: "false", ...env },
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => { output += text; });
    return new Promise((resolve) => {
      child.on("close", (status) => resolve({ status, output, calls: read("calls.txt").trim().split("\n").filter(Boolean) }));
    });
  };
  return { run, change, json, read, write: (name, text) => writeFileSync(at(name), text), exists: (name) => existsSync(at(name)) };
}
const changes = (calls) => calls.filter((c) => !/^(whoami|deployments list|r2 bucket info|d1 list)/.test(c));
const refuses = ({ status, output, calls }, message) => {
  assert.match(output, message);
  assert.equal(status, 1);
  assert.deepEqual(changes(calls), []);
};

describe("setup and settings", { concurrency: 4 }, () => {
  it("setup makes a library out of a fresh clone", async () => {
    const { run, json } = clone();
    const { status, output, calls } = await run("npm run setup");
    assert.equal(status, 0, output);
    assert.match(output, /create your account:\s+https:\/\/photos\.ana\.workers\.dev\n[^]*right away[^]*npm run admin-link/);
    assert.doesNotMatch(output, /\/join\//);
    assert.deepEqual(json("settings.jsonc"), { database_id: ID, address: "https://photos.ana.workers.dev" });
    assert.equal(json("wrangler.json").d1_databases[0].database_id, ID);
    assert.deepEqual(changes(calls).map((c) => c.split(" --")[0]), ["r2 bucket create photos", "d1 create photos", "build", "d1 migrations apply DB", "deploy"]);
    refuses(await run("npm run setup"), /Already set up/);
    assert.equal((await run("npm run deploy")).status, 0);
  });

  it("setup says so when you are signed out", async () => {
    refuses(await clone({ accounts: null }).run("npm run setup"), /not signed in.*npx wrangler login/s);
    refuses(await clone({ failing: "whoami" }).run("npm run setup"), /a made-up failure[^]*Could not check whether/);
  });

  it("setup doesn't guess between accounts", async () => {
    const { run, json } = clone({ accounts: [ANA, { id: "f".repeat(32), name: "Work" }] });
    refuses(await run("npm run setup"), /several Cloudflare accounts[^]*Work/);
    assert.equal((await run("npm run setup", { CLOUDFLARE_ACCOUNT_ID: "f".repeat(32) })).status, 0);
    assert.equal(json("wrangler.json").account_id, "f".repeat(32));
  });

  it("setup leaves what it finds alone unless told otherwise", async () => {
    const theirs = { uuid: THEIRS, name: "photos", created_at: "2025-03-04T00:00:00Z" };
    for (const [found, message] of [
      [{ buckets: ["photos"] }, /R2 bucket called photos/],
      [{ databases: [theirs] }, /D1 database called photos \(created 2025-03-04\)/],
      [{ workers: ["photos"] }, /Worker \(website\) called photos/],
    ]) {
      const { run, exists } = clone(found);
      refuses(await run("npm run setup"), message);
      assert.equal(exists("settings.jsonc"), false);
    }
    const { run, json } = clone({ buckets: ["photos"], databases: [theirs], workers: ["photos"] });
    const { status, output, calls } = await run("npm run setup -- --use-existing");
    assert.equal(status, 0);
    // It may have an admin already, who gets in with a link as before.
    assert.match(output, /https:\/\/photos\.ana\.workers\.dev\/join\/[0-9a-f]{64}/);
    assert.equal(calls.some((c) => c.includes("create")), false);
    assert.equal(json("settings.jsonc").database_id, THEIRS);
  });

  it("setup can use another name", async () => {
    const { run, json } = clone({ buckets: ["photos"] });
    refuses(await run("npm run setup -- --name 'My Photos'"), /lowercase/);
    refuses(await run("npm run setup -- --name"), /Give a name/);
    assert.equal((await run("npm run setup -- --name family-photos")).status, 0);
    const config = json("wrangler.json");
    assert.deepEqual([config.name, config.r2_buckets[0].bucket_name, config.d1_databases[0].database_name], ["family-photos", "family-photos", "family-photos"]);
    assert.equal(json("settings.jsonc").address, "https://family-photos.ana.workers.dev");
  });

  it("setup stops when it can't tell what exists", async () => {
    for (const failing of ["deployments list", "r2 bucket info", "d1 list"]) refuses(await clone({ failing }).run("npm run setup"), /a made-up failure/);
  });

  for (const failing of ["r2 bucket create", "d1 create", "d1 migrations", "deploy"]) {
    it(`setup continues after stopping at: ${failing}`, async () => {
      const { run, change, json } = clone({ failing });
      assert.notEqual((await run("npm run setup")).status, 0);
      change({ failing: undefined });
      const { status, output } = await run("npm run setup");
      assert.equal(status, 0, output);
      const { buckets, databases } = json("account.json");
      assert.deepEqual([buckets.length, databases.length, json("settings.jsonc").database_id], [1, 1, ID]);
    });
  }

  it("setup says what to do when the site has no workers.dev address", async () => {
    const { run } = clone({ targets: ["photos.example.com (custom domain)"] });
    const { status, output } = await run("npm run setup");
    assert.equal(status, 1);
    assert.match(output, /address could not be read[^]*npm run admin-link/);
  });

  it("nothing touches the live site without settings", async () => {
    const { run, write } = clone();
    for (const command of ["npm run deploy", "npm run admin-link", "npm run admin-link -- https://photos.example.com"]) refuses(await run(command), /no settings\.jsonc/);
    for (const [text, message] of [
      ["{}", /no "database_id"/],
      ['{ "database_id": "00000000-0000-0000-0000-000000000000" }', /"database_id" has to be/],
      ['{ "database_id": "<your ID>" }', /"database_id" has to be/],
      [`{ "databse_id": "${ID}" }`, /no setting "databse_id"/],
      [`{ "database_id": "${ID}", "vars": [] }`, /"vars" has to be/],
      [`{\n"database_id": "${ID}"\n"address": 1 }`, /settings\.jsonc:\d: /],
    ]) {
      write("settings.jsonc", text);
      refuses(await run("npm run deploy"), message);
    }
  });

  it("Wrangler itself refuses too", async () => {
    const { run, write } = clone();
    const check = (command) => run("node scripts/config.mjs --check", { WRANGLER_COMMAND: command });
    assert.equal((await run("npm run -s config")).status, 0); // As `npm run dev` does
    assert.equal((await check("dev")).status, 0);
    refuses(await check("deploy"), /no settings\.jsonc/);
    refuses(await check("versions upload"), /no settings\.jsonc/);
    write("settings.jsonc", `{ "database_id": "${ID}" }`);
    refuses(await check("deploy"), /settings changed/);
    assert.equal((await run("npm run -s config")).status, 0);
    assert.equal((await check("deploy")).status, 0);
  });

  it("settings go on top of what everyone shares", async () => {
    const { run, write, read, json } = clone();
    write("settings.jsonc", `{
      // A comment, and a comma at the end
      "database_id": "${ID}",
      "import_bucket": "holidays",
      "vars": { "MAP_TILES": "" },
      "wrangler": { "workers_dev": true, "vars": { "MAP_CONTACT": "https://example.com" } },
    }`);
    assert.equal((await run("npm run -s config -- --live")).status, 0);
    const { r2_buckets, vars, workers_dev, triggers } = json("wrangler.json");
    assert.deepEqual(r2_buckets, [{ binding: "BUCKET", bucket_name: "photos" }, { bucket_name: "holidays", binding: "IMPORT_BUCKET" }]);
    assert.deepEqual([vars.MAP_TILES, vars.MAP_CONTACT, workers_dev, triggers.crons.length], ["", "https://example.com", true, 2]);
    assert.equal((await run("node scripts/config.mjs --set address=https://photos.example.com")).status, 0);
    assert.match(read("settings.jsonc"), /A comment/);
  });

  it("a wrangler.json made by hand is not overwritten", async () => {
    const { run, write, read } = clone();
    write("settings.jsonc", `{ "database_id": "${ID}" }`);
    write("wrangler.json", '{ "name": "mine" }');
    refuses(await run("npm run deploy"), /would be lost[^]*Moving your settings/);
    assert.equal(read("wrangler.json"), '{ "name": "mine" }');
  });

  it("the button's file agrees with what everyone shares, and names nobody's database", async () => {
    const parse = (name) => JSON.parse(readFileSync(join(root, name), "utf8").replace(/^\s*\/\/.*\n/gm, ""));
    const [button, base] = [parse("wrangler.jsonc"), parse("wrangler.base.jsonc")];
    const names = (config) => ({ ...config, name: "", r2_buckets: config.r2_buckets.map((b) => ({ ...b, bucket_name: "" })), d1_databases: config.d1_databases.map((d) => ({ ...d, database_name: "" })) });
    const { workers_dev, ...shared } = names(button);
    for (const [key, value] of Object.entries(shared)) assert.deepEqual(value, names(base)[key], key);
    assert.equal(workers_dev, true);
    assert.equal(button.d1_databases[0].database_id, "00000000-0000-0000-0000-000000000000");
    for (const name of [button.name, button.r2_buckets[0].bucket_name, button.d1_databases[0].database_name]) assert.notEqual(name, "photos");
  });

  // What Cloudflare does to the file: the names from its page and the ID of the new database, in place.
  const filled = (text) => text.replace('"name": "photoflare"', '"name": "our-photos"').replace('"bucket_name": "photoflare"', '"bucket_name": "our-files"')
    .replace('"database_name": "photoflare"', '"database_name": "our-data"').replace("00000000-0000-0000-0000-000000000000", ID);

  it("a copy made by the button deploys without settings.jsonc, now and later", async () => {
    const { run, write, read, json } = clone();
    write("wrangler.jsonc", filled(read("wrangler.jsonc")));
    for (let time = 1; time <= 2; time++) {
      const { status, output, calls } = await run("npm run deploy", { CI: "true", WORKERS_CI: "1" });
      assert.equal(status, 0, output);
      assert.deepEqual(calls, ["build", "d1 migrations apply DB --remote", "deploy"]);
    }
    const { $schema, ...base } = JSON.parse(readFileSync(join(root, "wrangler.base.jsonc"), "utf8").replace(/^\s*\/\/.*\n/gm, ""));
    const { $schema: _, ...config } = json("wrangler.json");
    assert.deepEqual(config, {
      ...base, name: "our-photos", workers_dev: true,
      r2_buckets: [{ binding: "BUCKET", bucket_name: "our-files" }],
      d1_databases: [{ ...base.d1_databases[0], database_name: "our-data", database_id: ID }],
    });
    assert.equal((await run("node scripts/config.mjs --check", { WRANGLER_COMMAND: "deploy" })).status, 0);
    const link = await run("npm run admin-link -- https://our-photos.ana.workers.dev");
    assert.match(link.output, /https:\/\/our-photos\.ana\.workers\.dev\/join\/[0-9a-f]{64}/);
  });

  it("a copy made by the button can add vars, but not undo what updates bring", async () => {
    const { run, write, read, json } = clone();
    write("wrangler.jsonc", filled(read("wrangler.jsonc")).replace('"workers_dev": true,', '"workers_dev": true, "vars": { "CONTENT_SEARCH_PER_DAY": 20 },').replace("2026-12-17", "2020-01-01"));
    assert.equal((await run("npm run deploy")).status, 0);
    assert.equal(json("wrangler.json").vars.CONTENT_SEARCH_PER_DAY, 20);
    assert.notEqual(json("wrangler.json").compatibility_date, "2020-01-01");
  });

  it("the button's file changes nothing for someone with settings.jsonc", async () => {
    const { run, write, read, json } = clone();
    write("wrangler.jsonc", filled(read("wrangler.jsonc")));
    write("settings.jsonc", `{ "database_id": "${THEIRS}" }`);
    assert.equal((await run("npm run deploy")).status, 0);
    const { name, r2_buckets, d1_databases, workers_dev } = json("wrangler.json");
    assert.deepEqual([name, r2_buckets[0].bucket_name, d1_databases[0].database_name, d1_databases[0].database_id, workers_dev], ["photos", "photos", "photos", THEIRS, undefined]);
  });

  it("a build machine refuses a copy without a database", async () => {
    const { run } = clone();
    const env = { CI: "true", WORKERS_CI: "1", WRANGLER_COMMAND: "deploy" };
    refuses(await run("npm run deploy", env), /Deploy to Cloudflare/);
    refuses(await run("node scripts/config.mjs --check", env), /Deploy to Cloudflare/);
  });
});
