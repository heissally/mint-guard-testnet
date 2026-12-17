// Step 11b (TESTNET): ask the v2 guard, inside Lit, for its details.
//
// Usage: npm run guard2:address                  (the test owner's guard)
//        npm run guard2:address -- --owner 0x…   (that wallet's guard)
//
// Runs the guard's "address" op: it returns its guard id and public encryption
// key (derived from its own code) plus the settings fixed in its code. This is
// exactly what a bot will hand a user for the encryption page, so it's saved
// as guards/v2-testnet-<owner>.details.json. Check it with guard:verify before
// encrypting anything. Costs about $0.01 of Lit credit; moves nothing.

import { writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { runLitAction } from "../src/lit.mjs";
import { guardOwner, loadGuardV2, updateGuardV2Info } from "../src/guard-v2-files.mjs";

const { owner } = guardOwner(process.argv.slice(2));
const { code, info, paths } = loadGuardV2("testnet", owner);

console.log(`Asking the testnet v2 guard (CID ${info.cid}) for its details...`);
const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: { op: "address" } });
const res = r.response && typeof r.response === "object" ? r.response : null;
if (r.hasError || !res) throw new Error(`Lit reported an error or an unexpected answer. Logs: ${r.logs}`);
if (!res.ok) throw new Error(`The guard refused: ${res.reason}`);
const expected = { version: "mint-guard-v2", owner: info.owner, chainId: info.chainId, vault: info.vault, maxSpendWei: info.maxSpendWei };
for (const [k, v] of Object.entries(expected)) {
  if (res[k] !== v) throw new Error(`The guard reports ${k} = ${res[k]}, expected ${v}. Stopping.`);
}
if (!/^0x04[0-9a-fA-F]{128}$/.test(res.encryptionPublicKey) || ethers.utils.computeAddress(res.encryptionPublicKey) !== res.guard) {
  throw new Error("The guard's id and encryption key don't match. Stopping: paste this back.");
}
if (info.guard && info.guard !== res.guard) throw new Error(`The guard now reports id ${res.guard}, but earlier ${info.guard}. Stopping.`);
updateGuardV2Info("testnet", owner, { guard: res.guard, encryptionPublicKey: res.encryptionPublicKey });
writeFileSync(paths.details, JSON.stringify(res) + "\n");

console.log(`Lit run took ${r.ms} ms (${res.version}).\n`);
console.log(`Guard id:           ${res.guard}   (not a wallet: never send funds to it)`);
console.log(`Encryption key:     ${res.encryptionPublicKey.slice(0, 20)}…${res.encryptionPublicKey.slice(-8)}`);
console.log(`WL wallet (owner):  ${res.owner}`);
console.log(`Vault PKP:          ${res.vault}`);
console.log(`Spending ceiling:   ${ethers.utils.formatEther(res.maxSpendWei)} ETH on NFTs per mint`);
console.log(`Chain:              ${res.chainId}`);
console.log(`\nSaved the guard details (what a bot would hand the user) to ${paths.details} (guards/, not committed).`);
console.log(`Next, before encrypting anything: npm run guard:verify -- ${paths.details}`);
