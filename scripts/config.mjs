// Writes wrangler.json: wrangler.base.jsonc, which everyone shares, with your own settings.jsonc on top.
// Wrangler prefers that file to wrangler.jsonc, which is there for the "Deploy to Cloudflare" button: Cloudflare writes the
// database it made into the wrangler.jsonc of the person's own copy, and that copy then needs no settings.jsonc.
//
// The type check and the tests read wrangler.base.jsonc alone, so nobody's settings change their result.
//   node scripts/config.mjs              for local work, which needs no settings
//   node scripts/config.mjs --live       for anything that touches the live site: stops without settings
//   node scripts/config.mjs --check      run by Wrangler itself before it builds, so `wrangler deploy` is safe too
//   node scripts/config.mjs --get address
//   node scripts/config.mjs --set database_id=… address=…
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applyEdits, modify, parse, printParseErrorCode } from "jsonc-parser";

const at = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const SETTINGS = at("settings.jsonc");
const BUTTON = at("wrangler.jsonc");
const OUTPUT = at("wrangler.json");
const HEADER = "// Made by scripts/config.mjs from wrangler.base.jsonc and settings.jsonc. Don't edit it: change settings.jsonc instead.\n";
const NEW_SETTINGS = `// Your own settings. Git ignores this file, so updates never touch it. Keep a copy somewhere safe.
// What else can go in here: "Optional features and settings" in the README. Then run: npm run deploy
{}
`;
const NO_SETTINGS = `There is no settings.jsonc, so it isn't known which database this is for. Nothing was changed.
- First time here? Run: npm run setup
- Already have a library? See "Moving your settings" in the README.
- Used the "Deploy to Cloudflare" button? Then wrangler.jsonc has to have the "database_id" that Cloudflare put there.`;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value !== "";
/** What each setting has to look like. */
const KEYS = {
  database_id: [(v) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v) && /[^0-]/.test(v), "the ID of your D1 database"],
  address: [(v) => isText(v) && /^https:\/\/[^/\s]+$/.test(v), "an address like https://photos.example.com, without a slash at the end"],
  name: [(v) => isText(v) && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(v), "3 to 63 lowercase letters, digits and hyphens"],
  account_id: [(v) => /^[0-9a-f]{32}$/i.test(v), "the ID of your Cloudflare account"],
  import_bucket: [(v) => isText(v) || (isObject(v) && isText(v.bucket_name)), "the name of a bucket"],
  vars: [isObject, 'a list like { "MAP_TILES": "" }'],
  wrangler: [isObject, 'a list like { "workers_dev": true }'],
};

function readJsonc(file) {
  const errors = [];
  const text = readFileSync(file, "utf8");
  const value = parse(text, errors, { allowTrailingComma: true });
  if (errors.length) {
    const line = text.slice(0, errors[0].offset).split("\n").length;
    throw new Error(`${file}:${line}: ${printParseErrorCode(errors[0].error)}`);
  }
  if (!isObject(value)) throw new Error(`${file}: this has to be one { … }`);
  return value;
}

/** What Cloudflare filled in for someone who used the button, as settings. Null in any other copy, which has no database there. */
function readButton() {
  if (!existsSync(BUTTON)) return null;
  const { vars, ...own } = readJsonc(BUTTON);
  const database_id = own.d1_databases?.find((one) => one.binding === "DB")?.database_id;
  if (!KEYS.database_id[0](database_id)) return null;
  if (!own.r2_buckets?.some((one) => one.binding === "BUCKET")) throw new Error('wrangler.jsonc has no bucket for "BUCKET". Nothing was changed.');
  // The rest of what everyone shares comes from wrangler.base.jsonc, so that updates never have to touch this file.
  for (const key of Object.keys(readJsonc(at("wrangler.base.jsonc")))) if (!["name", "r2_buckets", "d1_databases"].includes(key)) delete own[key];
  return { database_id, vars, wrangler: own };
}

/** Null when there are none. */
function readSettings() {
  const settings = readOwnSettings();
  if (settings?.database_id) return settings;
  const button = readButton();
  if (!button) return settings;
  return { ...button, ...settings, vars: { ...button.vars, ...settings?.vars }, wrangler: { ...button.wrangler, ...settings?.wrangler } };
}

function readOwnSettings() {
  if (!existsSync(SETTINGS)) return null;
  const settings = readJsonc(SETTINGS);
  for (const [key, value] of Object.entries(settings)) {
    if (!Object.hasOwn(KEYS, key)) throw new Error(`settings.jsonc: there is no setting "${key}". There are: ${Object.keys(KEYS).join(", ")}`);
    const [valid, expected] = KEYS[key];
    if (!valid(value)) throw new Error(`settings.jsonc: "${key}" has to be ${expected}`);
  }
  return settings;
}

function render(settings) {
  const { name, database_id, account_id, import_bucket, vars, wrangler } = settings ?? {};
  const config = { ...readJsonc(at("wrangler.base.jsonc")), ...wrangler };
  const change = (list, binding, values) => list.map((one) => (one.binding === binding ? { ...one, ...values } : one));
  if (name) {
    config.name = name;
    config.r2_buckets = change(config.r2_buckets, "BUCKET", { bucket_name: name });
    config.d1_databases = change(config.d1_databases, "DB", { database_name: name });
  }
  if (database_id) config.d1_databases = change(config.d1_databases, "DB", { database_id });
  if (account_id) config.account_id = account_id;
  if (import_bucket) {
    const bucket = typeof import_bucket === "string" ? { bucket_name: import_bucket } : import_bucket;
    config.r2_buckets = [...config.r2_buckets, { ...bucket, binding: "IMPORT_BUCKET" }];
  }
  if (vars) config.vars = { ...config.vars, ...vars };
  return `${HEADER}${JSON.stringify(config, null, 2)}\n`;
}

/** The settings, if they are enough for the live site. */
function liveSettings() {
  const settings = readSettings();
  if (!settings) throw new Error(NO_SETTINGS);
  if (!settings.database_id) throw new Error('settings.jsonc has no "database_id". Nothing was changed. To set up a new library, run: npm run setup');
  return settings;
}

function write(settings = readSettings()) {
  const text = render(settings);
  const current = existsSync(OUTPUT) ? readFileSync(OUTPUT, "utf8") : null;
  if (current === text) return;
  if (current !== null && !current.startsWith(HEADER)) {
    throw new Error(`wrangler.json is made by this project, and the one here would be lost. Nothing was changed.
See "Moving your settings" in the README, then delete wrangler.json.`);
  }
  writeFileSync(OUTPUT, text);
}

function main([action, ...rest]) {
  if (action === undefined) write();
  else if (action === "--live") write(liveSettings());
  else if (action === "--check") {
    if (!/deploy|upload/.test(process.env.WRANGLER_COMMAND ?? "")) return;
    const settings = liveSettings();
    if (!existsSync(OUTPUT) || render(settings) !== readFileSync(OUTPUT, "utf8")) throw new Error("Your settings changed since the last build. Nothing was deployed. Run: npm run deploy");
  } else if (action === "--get") console.log(readSettings()?.[rest[0]] ?? "");
  else if (action === "--set") {
    let text = existsSync(SETTINGS) ? readFileSync(SETTINGS, "utf8") : NEW_SETTINGS;
    for (const pair of rest) {
      const [key, value] = pair.split(/=(.*)/s);
      text = applyEdits(text, modify(text, [key], value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
    }
    writeFileSync(SETTINGS, text);
  } else throw new Error(`Unknown option ${action}`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
