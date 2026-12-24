#!/usr/bin/env node
// Makes app/web/common-passwords.txt out of lists of common and leaked passwords, one per line:
//   node scripts/common-passwords.mjs <list>…
// It was made from two lists in https://github.com/danielmiessler/SecLists (MIT license), under
// Passwords/Common-Credentials: 100k-most-used-passwords-NCSC.txt and xato-net-10-million-passwords-1000000.txt.
//
// Only those long enough to be accepted here matter. The lists hold things that people typed, so just the first five
// bytes of each one's SHA-256 go into the file. A password that isn't on it matches by accident once in 100 million.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MIN_PASSWORD } from "../src/shared.ts";

const found = new Set();
for (const file of process.argv.slice(2)) {
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const password = line.normalize("NFC").toLowerCase();
    if ([...password].length >= MIN_PASSWORD) found.add(createHash("sha256").update(password).digest("hex").slice(0, 10));
  }
}
if (found.size === 0) throw new Error("Give one or more lists of passwords");
writeFileSync(fileURLToPath(new URL("../app/web/common-passwords.txt", import.meta.url)), `${Buffer.from([...found].sort().join(""), "hex").toString("base64")}\n`);
console.log(`${found.size} passwords`);
