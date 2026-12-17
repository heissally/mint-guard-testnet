// The OpenSea API key in .env. The key is never printed, and it is sent only
// to api.opensea.io.
//
// Usage: npm run opensea:save-key    save a full key (opensea.io/settings/developer),
//                                    pasted at a hidden prompt
//        npm run opensea:check-key   check the saved key and its expiry, and read one
//                                    real drop with it (changes nothing)
//        npm run opensea:key         get a free instant key, which lasts 7 days
//
// Every key is checked with one or two read-only calls before it is saved. A key that still works is never replaced by a free one.

import { execFileSync } from "node:child_process";
import { hasEnvValue, readEnvValues, setEnvValue } from "../src/env-file.mjs";
import { ask, askHidden, cleanPaste } from "../src/prompt.mjs";
import { KEY_ENV, KeyProblem, WARN_BEFORE_MS, checkNewKey, createInstantKey, describeKey, isApiKeyShape, isPastedTwice, keyInfo, readRealDrop } from "../src/opensea-key.mjs";

function show(i) {
  console.log(`  Expires:     ${i.expiresAt || "OpenSea gives no expiry date"}`);
  console.log(`  Rate limits: ${Object.entries(i.rateLimits).map(([k, v]) => `${k} ${v}`).join(", ") || "not stated"}`);
}

async function saveKey() {
  if (hasEnvValue(KEY_ENV) && (await ask(`.env already has ${KEY_ENV}. Replace it? Type yes to continue: `)).trim().toLowerCase() !== "yes") {
    console.log("Nothing was changed.");
    return;
  }
  const key = cleanPaste(await askHidden("Paste the OpenSea API key once (nothing will show), then press Enter: "));
  if (isPastedTwice(key)) throw new KeyProblem("That looks like the same text pasted twice. It wasn't sent anywhere, and nothing was saved. Run this again and paste once.");
  if (!isApiKeyShape(key)) throw new KeyProblem("That doesn't look like an OpenSea API key. It wasn't sent anywhere, and nothing was saved.");
  console.log(`Received ${describeKey(key)}. Checking it with OpenSea...`);
  const i = await checkNewKey(key, {
    onRetry: (reason, left) => console.log(`  Refused${reason ? ` ("${reason}")` : ""}. A new key may need a moment: trying again in 20 seconds (${left} left, Ctrl+C to stop).`),
  });
  if (!i.valid) {
    throw new KeyProblem([
      `OpenSea still refuses that key${i.reason ? ` ("${i.reason}")` : ""}, in small letters and in capitals, on both read-only checks. Nothing was saved.`,
      `For OpenSea support (safe to share): GET /api/v2/auth/keys/info and GET /api/v2/drops, header X-API-KEY, HTTP 401, ${new Date().toISOString()}${i.ref ? `, cf-ray ${i.ref}` : ""}`,
    ].join("\n"));
  }
  if (i.key !== key) console.log("It works with the other letter case, so I'm saving it that way.");
  setEnvValue(KEY_ENV, i.key);
  console.log(`OpenSea accepts this key. Saved it in .env as ${KEY_ENV} (not shown).`);
  show(i);
}

async function checkKey() {
  const key = readEnvValues([KEY_ENV])[KEY_ENV];
  if (!key) throw new KeyProblem("There's no OpenSea key in .env yet. Run npm run opensea:save-key.");
  const i = await keyInfo(key);
  if (!i.valid) throw new KeyProblem("OpenSea refuses the saved key: it has expired or was revoked. Save a new one with npm run opensea:save-key.");
  console.log("The saved OpenSea key works.");
  show(i);
  console.log("Reading a real drop on Robinhood Chain with it (read-only)...");
  const d = await readRealDrop(key);
  if (!d) {
    console.log("  Not proven: OpenSea answered from stored copies, which don't check the key. Try again in a few minutes.");
    return;
  }
  console.log(`  Drop:        ${d.name} (${d.chain}), ${d.stages} stage(s), minting now: ${d.minting ? "yes" : "no"}`);
  console.log(`  Contract:    ${d.contract}`);
  console.log("The key works with real drops. Nothing was signed, sent or changed.");
}

async function freeKey() {
  const current = readEnvValues([KEY_ENV])[KEY_ENV];
  const i = current ? await keyInfo(current) : null;
  if (i && i.valid && !(Date.parse(i.expiresAt) - Date.now() <= WARN_BEFORE_MS)) {
    console.log("Your saved OpenSea key still works, so I didn't ask for a new one.");
    return show(i);
  }
  const made = await createInstantKey();
  setEnvValue(KEY_ENV, made.key);
  console.log(`Saved a free OpenSea key in .env as ${KEY_ENV} (not shown).`);
  show(made);
}

try {
  // .env must be git-ignored before a secret goes into it.
  try {
    execFileSync("git", ["check-ignore", "-q", ".env"]);
  } catch {
    throw new KeyProblem(".env is not git-ignored here. Stopping: nothing was saved.");
  }
  const mode = process.argv[2];
  if (process.argv.length > 3 || (mode && mode !== "--save" && mode !== "--check")) throw new KeyProblem("Use npm run opensea:save-key, opensea:check-key or opensea:key. Never put a key on the command line.");
  await (mode === "--save" ? saveKey() : mode === "--check" ? checkKey() : freeKey());
} catch (err) {
  console.error(err.message); // in plain words, no stack trace
  process.exitCode = 1;
}
