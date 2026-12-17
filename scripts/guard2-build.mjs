// Step 11a (TESTNET ONLY for now): build a v2 guard (option D).
//
// Usage: npm run guard2:build                    (ceiling 0.001 testnet ETH per mint)
//        npm run guard2:build -- --ceiling 0.002 (at most 0.01 on testnet)
//        npm run guard2:build -- --owner 0x…     (for that wallet; only its address is needed)
//
// Settings fixed into the guard's code:
//   owner        the WL wallet: --owner, or else the test owner standing in for one
//   vault        our dev PKP (PKP_ADDRESS), whose group will hold this guard's CID
//   maxSpendWei  the spending ceiling
//   chainId      Robinhood Chain testnet
// Writes guards/v2-testnet-<owner>.js (git-ignored) and asks Lit's free CID
// tool for its CID. Nothing is registered, signed or sent.
// Mainnet v2 guards come only after the security review.

import { ethers } from "ethers";
import { existsSync, readFileSync } from "node:fs";
import { guardSourceV2, GUARD_CHAINS } from "../src/guard-v2.mjs";
import { guardOwner, guardV2Paths, saveGuardV2 } from "../src/guard-v2-files.mjs";
import { getActionCid } from "../src/lit.mjs";
import { requirePkpAddress } from "../src/chains.mjs";

const args = process.argv.slice(2);
if (args.includes("--network") && args[args.indexOf("--network") + 1] !== "testnet") {
  throw new Error("v2 guards are testnet-only until the security review.");
}
const ceilingEth = args.includes("--ceiling") ? args[args.indexOf("--ceiling") + 1] : "0.001";
if (!/^[0-9]*\.?[0-9]+$/.test(ceilingEth || "")) throw new Error("--ceiling must be an amount of ETH, like 0.001");
const maxSpendWei = ethers.utils.parseEther(ceilingEth).toString();
if (ethers.BigNumber.from(maxSpendWei).isZero() || ethers.BigNumber.from(maxSpendWei).gt(ethers.utils.parseEther("0.01"))) {
  throw new Error("On testnet the ceiling must be above 0 and at most 0.01 ETH.");
}
const { owner, isTestOwner, flag } = guardOwner(args);
const vault = requirePkpAddress();
const network = "testnet";
const chainId = GUARD_CHAINS[network];

const settings = { chainId, maxSpendWei, owner, vault };
const code = guardSourceV2(settings);
const cid = await getActionCid(code);
if (!/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid)) throw new Error(`Lit returned something that isn't a CID: ${cid}`);

const paths = guardV2Paths(network, owner);
const before = existsSync(paths.info) ? JSON.parse(readFileSync(paths.info, "utf8")) : null;
if (before && before.cid !== cid) console.log(`Note: this replaces an older v2 build with a different CID (${before.cid}). Its key blob, if any, won't open in the new guard.`);
const keep = before && before.cid === cid ? Object.fromEntries(Object.entries(before).filter(([k]) => ["guard", "encryptionPublicKey", "wrapped", "checkedAt"].includes(k))) : {};

saveGuardV2(network, owner, code, {
  templateVersion: "v2",
  network,
  ...settings,
  cid,
  codeSha256: ethers.utils.sha256(ethers.utils.toUtf8Bytes(code)),
  builtAt: new Date().toISOString(),
  ...keep,
});

console.log("Built the testnet v2 guard (mints from the owner's own wallet).");
console.log(`  WL wallet (owner):  ${owner}${isTestOwner ? "  (the test owner)" : ""}`);
console.log(`  Vault PKP:          ${vault}`);
console.log(`  Spending ceiling:   ${ceilingEth} ETH on NFTs per mint`);
console.log(`Code: ${paths.code}`);
console.log(`CID:  ${cid}`);
console.log("\nNext: add the CID to the group (the vault PKP is already there), then ask the guard for its details:");
console.log(`  npm run lit:add-action -- ${paths.code} --name "mint-guard v2 testnet${isTestOwner ? "" : ` ${owner.slice(0, 6)}`}" --description "Mint Guard v2 (testnet): mints from the owner's own wallet, option D"`);
if (flag) console.log(`After that: npm run guard2:address --${flag}`);
