// Step 4a: build one user's guard from the template.
//
// Usage: npm run guard:build                       (testnet, for the test owner)
//        npm run guard:build -- --network mainnet --owner 0x...
//
// Writes guards/v1-<network>-<owner>.js (the exact code Lit will run) and asks
// Lit's free CID tool for its CID. Nothing is registered, signed or sent.
// Then add the CID to the Lit group with npm run lit:add-action.

import { ethers } from "ethers";
import { guardSource, GUARD_CHAINS } from "../src/guard.mjs";
import { getActionCid } from "../src/lit.mjs";
import { existsSync, readFileSync } from "node:fs";
import { saveGuard, guardPaths } from "../src/guard-files.mjs";
import { guardTarget } from "./guard-owner.mjs";

const { network, owner } = guardTarget(process.argv.slice(2));
const chainId = GUARD_CHAINS[network];
const code = guardSource({ owner, chainId });
const cid = await getActionCid(code);
if (!/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid)) throw new Error(`Lit returned something that isn't a CID: ${cid}`);

// Keep the wallet address Lit reported earlier, if the code hasn't changed.
const infoPath = guardPaths(network, owner).info;
const before = existsSync(infoPath) ? JSON.parse(readFileSync(infoPath, "utf8")) : null;
const keep = before && before.cid === cid && before.guard ? { guard: before.guard } : {};
if (before && before.cid !== cid) console.log(`Note: this replaces an older build with a different CID (${before.cid}).`);

const paths = saveGuard(network, owner, code, {
  templateVersion: "v1",
  network,
  chainId,
  owner,
  cid,
  codeSha256: ethers.utils.sha256(ethers.utils.toUtf8Bytes(code)),
  builtAt: new Date().toISOString(),
  ...keep,
});

console.log(`Built the ${network} guard (template v1) for owner ${owner}.`);
console.log(`Code: ${paths.code}`);
console.log(`CID:  ${cid}`);
console.log("\nThe guard's wallet address isn't known yet: Lit derives it from this CID.");
console.log("Next: add the CID to the group, then ask the guard for its address:");
console.log(`  npm run lit:add-action -- ${guardPaths(network, owner).code} --name "mint-guard v1 ${network}" --description "Mint Guard v1 (${network}), one owner"`);
