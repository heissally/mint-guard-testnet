// Step 7 (TESTNET ONLY): the Way B rehearsal on the test drop.
//
// Usage: npm run guard:rehearse
//
// 1. Opens a signed (allowlist) stage on the test drop about 25 seconds from
//    now: the test owner, standing in for OpenSea, signs the mint for the
//    guard wallet. On mainnet this is what OpenSea's build-mint returns.
// 2. The owner signs a MintApproval for exactly 1 more NFT at the stage price.
// 3. Starts ONE Lit run of the real guard right away. The guard pins real
//    time, checks everything, waits for the opening, signs and sends.
// 4. Reads where the mint landed: the block, its timestamp and how many
//    blocks into the opening second it was.
//
// Cost: one Lit run of about 25-30 s (about $0.30), 0.0001 testnet ETH for the
// NFT (paid to the test owner as creator and fee) plus a little gas.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { runLitAction } from "../src/lit.mjs";
import { loadGuard } from "../src/guard-files.mjs";
import { signApproval, newApprovalId } from "../src/guard.mjs";
import { loadTestnetOwner } from "../src/testnet-owner.mjs";
import { TESTDROP_INFO, TESTDROP_ABI, TEST_STAGE, buildMintSigned, stageMintParams } from "../src/testdrop.mjs";

const CHAIN_ID = 46630;
const LEAD_S = 25; // the stage opens this long after we start
const owner = await loadTestnetOwner(); // refuses anything but testnet
const provider = owner.provider;
const { code, info } = loadGuard("testnet", owner.address);
if (!info.guard) throw new Error("The guard's address isn't known yet. Run npm run guard:address first.");
const guard = info.guard;
const dropAddress = JSON.parse(readFileSync(TESTDROP_INFO, "utf8")).address;
const drop = new ethers.Contract(dropAddress, TESTDROP_ABI, provider);

// 1. Before: the guard must be idle, funded, and below the stage limits.
const [nonce, pending, balance, stats] = await Promise.all([
  provider.getTransactionCount(guard, "latest"),
  provider.getTransactionCount(guard, "pending"),
  provider.getBalance(guard),
  drop.getMintStats(guard),
]);
const minted = stats[0].toNumber();
console.log(`Guard ${guard}: nonce ${nonce}, ${ethers.utils.formatEther(balance)} testnet ETH, ${minted} minted from the test drop`);
if (pending !== nonce) throw new Error("The guard has a transaction still pending. Wait for it, then try again.");
if (minted >= 10) throw new Error("This guard has minted 10 from this test drop (the signer's limit). Deploy a new one: npm run testdrop:deploy -- --new");
if (stats[1].gte(stats[2])) throw new Error("The test drop is sold out. Deploy a new one: npm run testdrop:deploy -- --new");

// 2. The stage, the signed mint (OpenSea's part) and the owner's approval.
const startS = Math.ceil(Date.now() / 1000) + LEAD_S;
const quantity = 1;
const mintParams = stageMintParams(startS, startS + 3600, { ...TEST_STAGE, maxTotalMintableByWallet: minted + quantity });
const mintTx = await buildMintSigned(owner, CHAIN_ID, {
  nftContract: dropAddress, minter: guard, feeRecipient: owner.address, quantity, mintParams,
  salt: ethers.BigNumber.from(ethers.utils.randomBytes(16)).toString(),
});
const approval = {
  guard,
  nftContract: dropAddress,
  dropSlug: "mint-guard-test-drop",
  quantity: String(minted + quantity), // "in total for this wallet": the guard checks getMintStats
  maxPricePerNftWei: TEST_STAGE.mintPriceWei,
  notBefore: String(startS),
  notAfter: String(startS + 3600),
  id: newApprovalId(),
};
const signature = await signApproval(owner, CHAIN_ID, "MintApproval", approval);
console.log(`Stage opens at ${new Date(startS * 1000).toISOString()} (in about ${LEAD_S} s), price ${ethers.utils.formatEther(TEST_STAGE.mintPriceWei)} ETH.`);
console.log("Starting the guard in Lit now. It waits for the opening, so this takes about 30 s...");

// 3. One Lit run.
const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: { op: "mint", approval, signature, quantity, mintTx } });
const res = r.response && typeof r.response === "object" ? r.response : null;
if (r.hasError || !res) throw new Error(`Lit reported an error or an unexpected answer. Logs: ${String(r.logs).slice(0, 300)}`);
console.log(`Lit run took ${r.ms} ms.`);
if (!res.ok) {
  console.log(`The guard did not mint: ${res.reason}`);
  if (res.sends) console.log(`Sends: ${JSON.stringify(res.sends)}`);
  process.exit(1);
}
const t = res.timings;
const rel = (ms) => `${ms - startS * 1000 >= 0 ? "+" : ""}${ms - startS * 1000} ms`;
console.log(`\nInside the guard (real time, Cloudflare-synced ${t.realTimeSynced ? `to +/- ${t.realTimePlusMinusMs} ms` : "FAILED, used Lit's clock"}; Lit's clock was ${t.litAheadMs} ms off):`);
if (t.warmUpMs !== undefined) console.log(`  warm-up while waiting   ${t.warmUpMs === null ? "skipped (no time)" : `${t.warmUpMs} ms`}`);
console.log(`  mint transaction ready  ${rel(t.mintTxReadyAtRealMs)} after the opening (on mainnet OpenSea's answer adds ~150-220 ms here)`);
if (t.checkedAtRealMs !== undefined) {
  console.log(`  checked                 ${rel(t.checkedAtRealMs)}`);
  console.log(`  signed                  ${rel(t.signedAtRealMs)}`);
  console.log(`  read back               ${rel(t.verifiedAtRealMs)}   (ready to signed and checked: ${t.verifiedAtRealMs - t.mintTxReadyAtRealMs} ms)`);
} else {
  console.log(`  signed                  ${rel(t.signedAtRealMs)}`);
}
for (const s of res.sends) {
  const rtt = s.answeredAtRealMs !== undefined ? `, answered ${rel(s.answeredAtRealMs)} (${s.answeredAtRealMs - s.atRealMs} ms)` : "";
  console.log(`  sent to ${s.where.padEnd(9)}       ${rel(s.atRealMs)}${rtt}  ${s.accepted ? "accepted" : `not accepted: ${s.error}`}`);
}

// 4. Where did it land?
const receipt = await provider.waitForTransaction(res.txHash, 1, 60_000);
if (!receipt) throw new Error(`No receipt after 60 s for ${res.txHash}. Check the explorer.`);
const block = await provider.getBlock(receipt.blockNumber);
let blocksBefore = 0;
for (let n = receipt.blockNumber - 1; blocksBefore < 30; n--, blocksBefore++) {
  if ((await provider.getBlock(n)).timestamp !== block.timestamp) break;
}
const transfer = receipt.logs.find((l) => l.address === dropAddress && l.topics[0] === ethers.utils.id("Transfer(address,address,uint256)"));
const tokenId = transfer ? ethers.BigNumber.from(transfer.topics[3]).toString() : null;
const second = block.timestamp - startS;

console.log(`\n${receipt.status === 1 ? "MINTED" : "FAILED"}: ${res.txHash}`);
console.log(`  block ${receipt.blockNumber}, stamped ${new Date(block.timestamp * 1000).toISOString()} = ${second === 0 ? "the opening second" : `${second} s after the opening second`}`);
console.log(`  ${blocksBefore} earlier block(s) in that second, position ${receipt.transactionIndex} in its block`);
if (tokenId) console.log(`  NFT #${tokenId} is now in the guard wallet (deliver it with npm run guard:deliver)`);
console.log(`  gas used ${receipt.gasUsed}, explorer https://explorer.testnet.chain.robinhood.com/tx/${res.txHash}`);

mkdirSync("out", { recursive: true });
const file = `out/rehearsal-testnet-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(file, JSON.stringify({ startS, txHash: res.txHash, block: receipt.blockNumber, blockTimestamp: block.timestamp, blocksBefore, position: receipt.transactionIndex, status: receipt.status, tokenId, timings: t, sends: res.sends, litMs: r.ms }, null, 2) + "\n");
console.log(`Saved to ${file} (out/ is not committed).`);
