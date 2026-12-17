// Step 11d (TESTNET ONLY): set up a wallet's key in its v2 guard.
//
// Usage: npm run guard2:key -- --owner 0x…   a user's wallet. Asks for the
//          ENCRYPTED text from the local encryption page (tools/encrypt-key.html).
//          This script never sees the wallet's key.
//        npm run guard2:key                  the test owner, whose key is in .env:
//          does the page's part here, with the same scheme (src/keywrap.mjs; the
//          tests check the page and this code make identical blobs)
//
//   1. refuses unless guard:verify passed for these exact guard details;
//   2. gets the key encrypted to the guard's encryption key (the inner layer),
//      from the page or made here. It is never shown or saved;
//   3. runs the guard's "wrap" op: Lit wraps it with the vault PKP (outer layer);
//   4. runs the guard's "check" op: the guard opens both layers and must report
//      the owner's wallet;
//   5. saves only the double-locked blob, in guards/ (not committed).
// Costs two short Lit runs (about $0.02). Moves nothing.

import { existsSync, readFileSync } from "node:fs";
import { ethers } from "ethers";
import { runLitAction } from "../src/lit.mjs";
import { guardOwner, loadGuardV2, updateGuardV2Info } from "../src/guard-v2-files.mjs";
import { readInnerBlobText, wrapKeyForGuard } from "../src/keywrap.mjs";
import { askHidden, cleanPaste } from "../src/prompt.mjs";
import { TESTNET_OWNER_ENV } from "../src/testnet-owner.mjs";

const { owner, isTestOwner, flag } = guardOwner(process.argv.slice(2));
const { code, info, paths } = loadGuardV2("testnet", owner);
if (info.chainId !== 46630) throw new Error("guard2:key is for testnet guards only.");
if (!existsSync(paths.details)) throw new Error("No guard details yet. Run npm run guard2:address first (with the same --owner).");
const details = JSON.parse(readFileSync(paths.details, "utf8"));

// 1. Only after an independent check of these exact details.
const stampPath = `out/verified-${String(details.guard).toLowerCase()}.json`;
if (!existsSync(stampPath)) throw new Error(`This guard hasn't been verified. Run first: npm run guard:verify -- ${paths.details}`);
const stamp = JSON.parse(readFileSync(stampPath, "utf8"));
for (const k of ["guard", "encryptionPublicKey", "owner", "chainId", "maxSpendWei", "vault"]) {
  if (stamp.details[k] !== details[k]) throw new Error(`The verified details differ from the current ones (${k}). Run guard:verify again.`);
}
if (stamp.cid !== info.cid) throw new Error(`guard:verify checked CID ${stamp.cid}, but this guard's CID is ${info.cid}. Run guard:verify again.`);
console.log(`Guard ${details.guard} was verified at ${stamp.verifiedAt} (CID ${stamp.cid}).`);

if (details.owner !== owner) throw new Error(`These guard details are for ${details.owner}, not ${owner}.`);

// 2. Inner layer: made here for the test owner, or by the user in the local page.
let inner;
if (isTestOwner) {
  inner = await wrapKeyForGuard({ privateKey: process.env[TESTNET_OWNER_ENV], guardPublicKey: details.encryptionPublicKey, chainId: details.chainId, owner });
  console.log(`Encrypted the test owner's key (${owner}) to the guard on this computer.`);
} else {
  console.log(`\nIn the encryption page, encrypt the key of ${owner}, then press Copy.`);
  try {
    inner = readInnerBlobText(cleanPaste(await askHidden("Paste the ENCRYPTED text here, never the key itself (nothing will show), then press Enter: ")));
  } catch (err) {
    console.error(err.message); // a paste mistake: plain words, no stack trace
    process.exit(1);
  }
  console.log("Got the encrypted text. Only this guard's code can open it, inside Lit.");
}

const run = async (params) => {
  const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: params });
  const res = r.response && typeof r.response === "object" ? r.response : null;
  if (r.hasError || !res) throw new Error(`Lit reported an error or an unexpected answer. Logs: ${String(r.logs).slice(0, 300)}`);
  if (!res.ok) throw new Error(`The guard refused (${params.op}): ${res.reason}`);
  return { res, ms: r.ms };
};

// 3. Outer layer, in Lit.
const w = await run({ op: "wrap", inner });
console.log(`Wrapped with the vault PKP in Lit (${w.ms} ms run). The inner blob is discarded.`);

// 4. Both layers open, inside the guard, to the right wallet.
const c = await run({ op: "check", wrapped: w.res.wrapped });
if (c.res.wallet !== owner || c.res.isOwner !== true) throw new Error(`The guard opened the blob to ${c.res.wallet}, not ${owner}. Stopping.`);
console.log(`The guard opened both layers in Lit (${c.ms} ms run) and reports wallet ${c.res.wallet}: the right one.`);

// 5. Keep only the double-locked blob.
updateGuardV2Info("testnet", owner, { wrapped: w.res.wrapped, checkedAt: new Date().toISOString() });
console.log(`\nSaved the double-locked key blob (${w.res.wrapped.length} characters) in ${paths.info} (guards/, not committed).`);
console.log("The key itself was never shown, sent or saved anywhere.");
if (flag) console.log(`Next: npm run bot:link -- ${paths.details}`);
