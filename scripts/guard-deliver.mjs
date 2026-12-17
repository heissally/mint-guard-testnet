// Step 7b (TESTNET ONLY): the guard sends its NFTs to the owner.
//
// Usage: npm run guard:deliver            (every test-drop NFT the guard holds, from past rehearsals)
//        npm run guard:deliver -- 3 4     (just these token IDs)
//
// The owner signs a DeliverApproval tied to the guard wallet's current nonce
// and valid for 10 minutes, so it can be used once. The guard sends each NFT to
// the owner (the only place it can send them). Costs one short Lit run.

import { readdirSync, readFileSync } from "node:fs";
import { ethers } from "ethers";
import { runLitAction } from "../src/lit.mjs";
import { loadGuard } from "../src/guard-files.mjs";
import { signApproval, newApprovalId } from "../src/guard.mjs";
import { loadTestnetOwner } from "../src/testnet-owner.mjs";
import { TESTDROP_INFO, TESTDROP_ABI } from "../src/testdrop.mjs";

const CHAIN_ID = 46630;
const owner = await loadTestnetOwner(); // refuses anything but testnet
const provider = owner.provider;
const { code, info } = loadGuard("testnet", owner.address);
if (!info.guard) throw new Error("The guard's address isn't known yet. Run npm run guard:address first.");
const dropAddress = JSON.parse(readFileSync(TESTDROP_INFO, "utf8")).address;
const drop = new ethers.Contract(dropAddress, TESTDROP_ABI, provider);

// Which tokens: the ones given, or every token from past rehearsals.
let ids = process.argv.slice(2).filter((a) => /^[0-9]+$/.test(a));
if (!ids.length) {
  ids = readdirSync("out").filter((f) => f.startsWith("rehearsal-testnet-")).map((f) => JSON.parse(readFileSync(`out/${f}`, "utf8")).tokenId).filter(Boolean);
}
const held = [];
for (const id of [...new Set(ids)]) {
  const holder = await drop.ownerOf(id).catch(() => null);
  if (holder === info.guard) held.push(id);
}
if (!held.length) {
  console.log("The guard holds none of those test-drop NFTs. Nothing to deliver.");
  process.exit(0);
}
const tokenIds = held.slice(0, 8);

const nonce = await provider.getTransactionCount(info.guard, "pending");
const approval = {
  guard: info.guard,
  nftContract: dropAddress,
  tokenIds,
  nonce: String(nonce),
  notAfter: String(Math.floor(Date.now() / 1000) + 600),
  id: newApprovalId(),
};
const signature = await signApproval(owner, CHAIN_ID, "DeliverApproval", approval);
console.log(`Delivering NFT ${tokenIds.map((i) => `#${i}`).join(", ")} from the guard to the owner ${owner.address} (approval tied to nonce ${nonce})...`);

const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: { op: "deliver", approval, signature } });
const res = r.response && typeof r.response === "object" ? r.response : null;
if (r.hasError || !res) throw new Error(`Lit reported an error or an unexpected answer. Logs: ${String(r.logs).slice(0, 300)}`);
if (!res.ok) throw new Error(`The guard did not deliver: ${res.reason}`);
for (const tr of res.transfers) await provider.waitForTransaction(tr.txHash, 1, 60_000);
for (const id of tokenIds) console.log(`  NFT #${id}: now held by ${(await drop.ownerOf(id)) === owner.address ? "the owner" : "SOMEONE ELSE?"}`);
console.log(`Lit run took ${r.ms} ms. Transactions: ${res.transfers.map((x) => x.txHash).join(", ")}`);
