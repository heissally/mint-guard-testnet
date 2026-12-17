// Milestone 4: link an allowed Telegram account to its WL wallet and v2 guard.
//
// Usage: npm run bot:link -- guards/v2-testnet-0x….details.json
//
// Reads only PUBLIC information: the guard's details file (what guard2:address
// saved) and its CID. Refuses unless guard:verify passed for those exact
// details (out/verified-<guard>.json). Saves the link in data/users.json
// (git-ignored). No key, key blob or token is read or written.
// If more than one account is on the allowlist, add --telegram-id <id>.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { ethers } from "ethers";
import { readEnvValues } from "../src/env-file.mjs";
import { ALLOWED_ENV, parseAllowedIds } from "../src/allowlist.mjs";
import { NETWORKS } from "../src/chains.mjs";
import { USERS_PATH, saveUser } from "../src/users.mjs";

const args = process.argv.slice(2);
const file = args.find((a) => a.endsWith(".details.json"));
if (!file) throw new Error("Give the guard details file: npm run bot:link -- guards/v2-testnet-0x….details.json");
const details = JSON.parse(readFileSync(file, "utf8"));
if (details.version !== "mint-guard-v2") throw new Error("Only mint-guard-v2 guards can be linked.");
const network = Object.values(NETWORKS).find((n) => n.chainId === details.chainId);
if (!network) throw new Error(`Unknown chain ${details.chainId}.`);
if (network.key !== "testnet") throw new Error("Milestone 4 links testnet guards only.");

// The guard's CID, from its info file next to the details.
const infoPath = file.replace(/\.details\.json$/, ".json");
const info = JSON.parse(readFileSync(infoPath, "utf8"));

// Setup trust: guard:verify must have passed for exactly these details and this CID.
const stampPath = `out/verified-${String(details.guard).toLowerCase()}.json`;
if (!existsSync(stampPath)) throw new Error(`This guard hasn't been verified. Run first: npm run guard:verify -- ${file}`);
const stamp = JSON.parse(readFileSync(stampPath, "utf8"));
for (const k of ["guard", "encryptionPublicKey", "owner", "chainId", "maxSpendWei", "vault"]) {
  if (stamp.details[k] !== details[k]) throw new Error(`The verified details differ from this file (${k}). Run guard:verify again.`);
}
if (stamp.cid !== info.cid) throw new Error(`guard:verify checked CID ${stamp.cid}, but this guard's CID is ${info.cid}.`);

// Which Telegram account.
const allowed = parseAllowedIds(readEnvValues([ALLOWED_ENV])[ALLOWED_ENV]);
const i = args.indexOf("--telegram-id");
let telegramId = i !== -1 ? args[i + 1] : undefined;
if (!telegramId) {
  if (allowed.length !== 1) throw new Error(`There are ${allowed.length} accounts on the allowlist; add --telegram-id <id>.`);
  telegramId = allowed[0];
}
if (!allowed.includes(telegramId)) throw new Error("That Telegram account isn't on the allowlist. Run npm run telegram:allow first.");

try {
  execFileSync("git", ["check-ignore", "-q", USERS_PATH]);
} catch {
  throw new Error(`${USERS_PATH} is not git-ignored here. Stopping: nothing was saved.`);
}
saveUser(telegramId, {
  network: network.key,
  chainId: details.chainId,
  wallet: details.owner,
  guard: details.guard,
  cid: info.cid,
  maxSpendWei: details.maxSpendWei,
  vault: details.vault,
  linkedAt: new Date().toISOString(),
});

console.log(`Linked the allowlisted Telegram account to:`);
console.log(`  WL wallet:         ${details.owner}  (${network.name})`);
console.log(`  Mint guard id:     ${details.guard}  (verified ${stamp.verifiedAt})`);
console.log(`  Spending ceiling:  ${ethers.utils.formatEther(details.maxSpendWei)} ETH per mint`);
console.log(`Saved in ${USERS_PATH} (git-ignored). Next: npm run bot`);
