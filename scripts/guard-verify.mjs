// Setup trust (docs/milestone-3-design.md): is a guard's encryption key really
// the published guard code's? Run this BEFORE encrypting a key to a guard.
//
// Usage: npm run guard:verify -- <guard details file>
//
// It uses ONLY the details file (what the bot handed out) and this repo's
// published template. It does not look at guards/ or trust anything we saved:
//   1. rebuilds the guard's code: the v2 template + the settings in the details
//      (chain, WL wallet, spending ceiling, vault);
//   2. asks Lit's free CID tool for that code's CID;
//   3. runs the code's "address" op in Lit. Lit derives the key from the code
//      alone, the same in every Lit account, so anyone can run this with their
//      own account (set VERIFY_LIT_USAGE_KEY to use a different usage key; its
//      group must include the CID);
//   4. compares the guard id and encryption key with the details.
// It also shows that a FAKE guard (an attacker's key with a matching id) would
// be caught, using the same Lit answer. Costs about $0.01 of Lit credit.
//
// On success it records the check in out/verified-<guard id>.json, which
// guard2:key requires before it will encrypt anything.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { guardSourceV2, readTemplateV2, TEMPLATE_V2_PATH } from "../src/guard-v2.mjs";
import { getActionCid, runLitAction } from "../src/lit.mjs";

const file = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (!file) throw new Error("Give the guard details file: npm run guard:verify -- guards/v2-testnet-0x….details.json");
const details = JSON.parse(readFileSync(file, "utf8"));
const usageKey = process.env.VERIFY_LIT_USAGE_KEY || process.env.LIT_USAGE_KEY;
const keyName = process.env.VERIFY_LIT_USAGE_KEY ? "VERIFY_LIT_USAGE_KEY" : "LIT_USAGE_KEY";

// The fields a guard's details must have, and nothing more is used.
for (const k of ["version", "guard", "encryptionPublicKey", "owner", "chainId", "maxSpendWei", "vault"]) {
  if (details[k] === undefined) throw new Error(`The details have no "${k}".`);
}
if (details.version !== "mint-guard-v2") throw new Error(`This checks mint-guard-v2 guards; the details say ${details.version}.`);

// 1. Rebuild from the published template and the settings in the details.
const template = readTemplateV2();
const settings = { chainId: details.chainId, maxSpendWei: details.maxSpendWei, owner: details.owner, vault: details.vault };
const code = guardSourceV2(settings, template);
console.log(`Template: ${TEMPLATE_V2_PATH.split("/").slice(-2).join("/")}, SHA-256 ${createHash("sha256").update(template).digest("hex")}`);
console.log(`Settings from the details: chain ${settings.chainId}, WL wallet ${settings.owner}, ceiling ${ethers.utils.formatEther(settings.maxSpendWei)} ETH, vault ${settings.vault}`);

// 2. Its CID.
const cid = await getActionCid(code);
console.log(`Rebuilt guard's CID: ${cid}`);

// 3. Ask that exact code for its key.
let r;
try {
  r = await runLitAction({ usageKey, code, jsParams: { op: "address" } });
} catch (err) {
  if (/403/.test(err.message)) {
    throw new Error(`Lit won't run this CID with ${keyName}. Add ${cid} to a group that key can run (npm run lit:add-action -- ${cid}), then try again.`);
  }
  throw err;
}
const res = r.response && typeof r.response === "object" ? r.response : null;
if (r.hasError || !res || !res.ok) throw new Error(`The rebuilt guard didn't answer: ${res ? res.reason : r.logs}`);
console.log(`Ran it in Lit with ${keyName} (${r.ms} ms).`);

// 4. Compare.
const same = (d) => d.guard === res.guard && d.encryptionPublicKey === res.encryptionPublicKey && d.owner === res.owner && d.chainId === res.chainId && d.maxSpendWei === res.maxSpendWei && d.vault === res.vault;
const genuine = same(details);

// A fake guard with a matching id, as an attacker would make it.
const attacker = ethers.Wallet.createRandom();
const fake = { ...details, guard: attacker.address, encryptionPublicKey: attacker.publicKey };
const fakeCaught = !same(fake);

console.log("");
console.log(`Guard id in the details:        ${details.guard}`);
console.log(`Guard id from the code in Lit:  ${res.guard}`);
console.log(`Encryption key matches:         ${details.encryptionPublicKey === res.encryptionPublicKey ? "yes" : "NO"}`);
console.log(`A fake guard with a matching id: ${fakeCaught ? "caught (its key isn't the code's)" : "NOT CAUGHT"}`);
if (!genuine) {
  console.log("\nNOT GENUINE: these details don't belong to the published guard code. Do NOT encrypt a key to this guard.");
  process.exit(1);
}
mkdirSync("out", { recursive: true });
const stamp = `out/verified-${res.guard.toLowerCase()}.json`;
writeFileSync(stamp, JSON.stringify({ verifiedAt: new Date().toISOString(), cid, templateSha256: createHash("sha256").update(template).digest("hex"), details: res, usageKey: keyName }, null, 2) + "\n");
console.log(`\nGENUINE: the encryption key belongs to the published v2 code with these settings (CID ${cid}).`);
console.log(`Also check the settings are the ones you expect: the WL wallet is yours, the ceiling is what you chose,`);
console.log(`and the vault (${res.vault}) is the project's published vault PKP.`);
console.log(`Recorded in ${stamp} (out/ is not committed).`);
