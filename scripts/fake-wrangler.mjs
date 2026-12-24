#!/usr/bin/env node
// Stands in for Wrangler in setup.test.mjs. The "account" is account.json next to the copy of the project.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const command = args.join(" ");
const account = JSON.parse(readFileSync("account.json", "utf8"));
const save = () => writeFileSync("account.json", JSON.stringify(account));
const fail = (text) => { console.error(text); process.exit(1); };
const config = () => (existsSync("wrangler.jsonc") ? JSON.parse(readFileSync("wrangler.jsonc", "utf8").replace(/^\/\/.*\n/, "")) : fail("no wrangler.jsonc"));
appendFileSync("calls.txt", `${command}\n`);

if (account.failing && command.startsWith(account.failing)) fail("a made-up failure");
if (command === "whoami --json") {
  if (!account.accounts) { console.log('{"loggedIn":false}'); process.exit(1); }
  console.log(JSON.stringify({ loggedIn: true, accounts: account.accounts }));
} else if (command.startsWith("deployments list")) {
  if (!account.workers.includes(args[3])) fail("This Worker does not exist on your account. [code: 10007]");
} else if (command.startsWith("r2 bucket info")) {
  if (!account.buckets.includes(args[3])) fail("The specified bucket does not exist. [code: 10006]");
} else if (command.startsWith("r2 bucket create")) {
  account.buckets.push(args[3]);
  save();
} else if (command === "d1 list --json") {
  console.log(JSON.stringify(account.databases));
} else if (command.startsWith("d1 create")) {
  account.databases.push({ uuid: "5a5a5a5a-1111-4222-8333-444444444444", name: args[2], created_at: "2026-12-25T00:00:00Z" });
  save();
} else if (command === "deploy") {
  const { name } = config();
  account.workers.push(name);
  save();
  const target = account.targets ?? [`https://${name}.ana.workers.dev`];
  if (process.env.WRANGLER_OUTPUT_FILE_PATH) appendFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, `${JSON.stringify({ type: "deploy", version: 1, targets: target })}\n`);
} else if (!/^d1 (migrations apply|execute) DB /.test(command)) fail(`unexpected: ${command}`);
