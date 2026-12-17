// Step 13 (TESTNET ONLY): the v2 rehearsal. The real v2 guard mints FROM the
// test owner's own wallet (standing in for a user's WL wallet) on the test drop.
//
// Usage: npm run guard2:rehearse
//
// 1. Opens a signed (WL-style) stage on the test drop about 25 seconds from
//    now: the test owner, standing in for OpenSea, signs the mint for its own
//    wallet. On mainnet this is what OpenSea's build-mint returns.
// 2. The WL wallet signs a MintApproval (domain version "2") for exactly 1
//    more NFT at the stage price, under the guard's spending ceiling.
// 3. Starts ONE Lit run of the real v2 guard with the double-locked key blob
//    (from guard2:key). The guard pins real time, checks the approval, opens
//    the blob inside Lit, waits for the opening, gets and checks the mint,
//    signs it from the WL wallet and sends it.
// 4. Checks on chain: the transaction came FROM the WL wallet, the NFT is in
//    the WL wallet, and where it landed relative to the opening.
//
// Cost: one Lit run of about 25-30 s (about $0.30), and from the test owner's
// wallet 0.0001 testnet ETH for the NFT (paid back to itself as creator and
// fee recipient) plus a little gas.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { runLitAction } from "../src/lit.mjs";
import { loadGuardV2 } from "../src/guard-v2-files.mjs";
import { signMintApprovalV2 } from "../src/guard-v2.mjs";
import { newApprovalId } from "../src/guard.mjs";
import { loadTestnetOwner } from "../src/testnet-owner.mjs";
import { TESTDROP_INFO, TESTDROP_ABI, TEST_STAGE, buildMintSigned, stageMintParams } from "../src/testdrop.mjs";

const CHAIN_ID = 46630;
const LEAD_S = 25; // the stage opens this long after we start
const owner = await loadTestnetOwner(); // refuses anything but testnet
const provider = owner.provider;
const { code, info } = loadGuardV2("testnet", owner.address);
if (!info.guard) throw new Error("The guard's details aren't known yet. Run npm run guard2:address first.");
if (!info.wrapped) throw new Error("The guard has no key blob yet. Run npm run guard2:key first.");
const guard = info.guard;
const dropAddress = JSON.parse(readFileSync(TESTDROP_INFO, "utf8")).address;
const drop = new ethers.Contract(dropAddress, TESTDROP_ABI, provider);

// 1. Before: the WL wallet must be idle, have enough ETH, and be below the stage limits.
const [nonce, pending, balanceBefore, stats] = await Promise.all([
  provider.getTransactionCount(owner.address, "latest"),
  provider.getTransactionCount(owner.address, "pending"),
  provider.getBalance(owner.address),
  drop.getMintStats(owner.address),
]);
const minted = stats[0].toNumber();
console.log(`v2 guard ${guard} (CID ${info.cid}), spending ceiling ${ethers.utils.formatEther(info.maxSpendWei)} ETH`);
console.log(`WL wallet (test owner) ${owner.address}: nonce ${nonce}, ${ethers.utils.formatEther(balanceBefore)} testnet ETH, ${minted} minted from the test drop`);
if (pending !== nonce) throw new Error("The WL wallet has a transaction still pending. Wait for it, then try again.");
if (minted >= 10) throw new Error("This wallet has minted 10 from this test drop (the signer's limit). Deploy a new one: npm run testdrop:deploy -- --new");
if (stats[1].gte(stats[2])) throw new Error("The test drop is sold out. Deploy a new one: npm run testdrop:deploy -- --new");
const quantity = 1;
const price = ethers.BigNumber.from(TEST_STAGE.mintPriceWei);
if (price.mul(quantity).gt(info.maxSpendWei)) throw new Error("The test stage price is above this guard's ceiling.");
const need = price.mul(quantity).add(ethers.utils.parseUnits("1", "gwei").mul(300000));
if (balanceBefore.lt(need)) throw new Error(`The WL wallet needs at least ${ethers.utils.formatEther(need)} testnet ETH (mint plus the guard's gas cap).`);

// 2. The stage, the signed mint (OpenSea's part, for the WL wallet itself) and the WL wallet's approval.
const startS = Math.ceil(Date.now() / 1000) + LEAD_S;
const mintParams = stageMintParams(startS, startS + 3600, { ...TEST_STAGE, maxTotalMintableByWallet: minted + quantity });
const mintTx = await buildMintSigned(owner, CHAIN_ID, {
  nftContract: dropAddress, minter: owner.address, feeRecipient: owner.address, quantity, mintParams,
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
const signature = await signMintApprovalV2(owner, CHAIN_ID, approval);
console.log(`Stage opens at ${new Date(startS * 1000).toISOString()} (in about ${LEAD_S} s), price ${ethers.utils.formatEther(TEST_STAGE.mintPriceWei)} ETH.`);
console.log("Starting the v2 guard in Lit now. It waits for the opening, so this takes about 30 s...");

// 3. One Lit run.
const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: { op: "mint", approval, signature, quantity, wrapped: info.wrapped, mintTx } });
const res = r.response && typeof r.response === "object" ? r.response : null;
if (r.hasError || !res) throw new Error(`Lit reported an error or an unexpected answer. Logs: ${String(r.logs).slice(0, 300)}`);
console.log(`Lit run took ${r.ms} ms.`);
if (JSON.stringify(res).includes(info.wrapped)) console.log("WARNING: the guard's answer contains the key blob. Paste this output back.");
if (!res.ok) {
  console.log(`The guard did not mint: ${res.reason}`);
  if (res.sends) console.log(`Sends: ${JSON.stringify(res.sends)}`);
  process.exit(1);
}
if (res.wallet !== owner.address) console.log(`WARNING: the guard reports wallet ${res.wallet}, not the WL wallet. Paste this output back.`);
const t = res.timings;
const rel = (ms) => `${ms - startS * 1000 >= 0 ? "+" : ""}${ms - startS * 1000} ms`;
console.log(`\nInside the guard (real time, Cloudflare-synced ${t.realTimeSynced ? `to +/- ${t.realTimePlusMinusMs} ms` : "FAILED, used Lit's clock"}; Lit's clock was ${t.litAheadMs} ms off):`);
console.log(`  key blob opened (both layers)  ${t.keyOpenMs} ms, before the opening`);
console.log(`  warm-up while waiting          ${t.warmUpMs === null ? "skipped (no time)" : `${t.warmUpMs} ms`}`);
console.log(`  mint transaction ready         ${rel(t.mintTxReadyAtRealMs)} after the opening (on mainnet OpenSea's answer adds ~150-220 ms here)`);
console.log(`  checked                        ${rel(t.checkedAtRealMs)}`);
console.log(`  signed                         ${rel(t.signedAtRealMs)}`);
console.log(`  read back                      ${rel(t.verifiedAtRealMs)}   (ready to signed and checked: ${t.verifiedAtRealMs - t.mintTxReadyAtRealMs} ms)`);
for (const s of res.sends) {
  const rtt = s.answeredAtRealMs !== undefined ? `, answered ${rel(s.answeredAtRealMs)} (${s.answeredAtRealMs - s.atRealMs} ms)` : "";
  const duplicate = !s.accepted && /nonce too low|already known/i.test(String(s.error)) && res.sends.some((o) => o.accepted);
  console.log(`  sent to ${s.where.padEnd(9)}              ${rel(s.atRealMs)}${rtt}  ${s.accepted ? "accepted" : duplicate ? `duplicate: the other copy got in first (${s.error})` : `not accepted: ${s.error}`}`);
}

// 4. On chain: from the WL wallet, NFT in the WL wallet, and where it landed.
const receipt = await provider.waitForTransaction(res.txHash, 1, 60_000);
if (!receipt) throw new Error(`No receipt after 60 s for ${res.txHash}. Check the explorer.`);
const block = await provider.getBlock(receipt.blockNumber);
let blocksBefore = 0;
for (let n = receipt.blockNumber - 1; blocksBefore < 30; n--, blocksBefore++) {
  if ((await provider.getBlock(n)).timestamp !== block.timestamp) break;
}
const transfer = receipt.logs.find((l) => l.address === dropAddress && l.topics[0] === ethers.utils.id("Transfer(address,address,uint256)"));
const tokenId = transfer ? ethers.BigNumber.from(transfer.topics[3]).toString() : null;
const holder = tokenId ? await drop.ownerOf(tokenId) : null;
const second = block.timestamp - startS;
const balanceAfter = await provider.getBalance(owner.address);

console.log(`\n${receipt.status === 1 ? "MINTED" : "FAILED"}: ${res.txHash}`);
console.log(`  sent from ${receipt.from} ${receipt.from === owner.address ? "(the WL wallet itself)" : "(NOT the WL wallet!)"}`);
console.log(`  block ${receipt.blockNumber}, stamped ${new Date(block.timestamp * 1000).toISOString()} = ${second === 0 ? "the opening second" : `${second} s after the opening second`}`);
console.log(`  ${blocksBefore} earlier block(s) in that second, position ${receipt.transactionIndex} in its block`);
if (tokenId) console.log(`  NFT #${tokenId} is held by ${holder} ${holder === owner.address ? "(the WL wallet: nothing to deliver)" : "(NOT the WL wallet!)"}`);
console.log(`  gas used ${receipt.gasUsed}; the WL wallet's balance went from ${ethers.utils.formatEther(balanceBefore)} to ${ethers.utils.formatEther(balanceAfter)} ETH (the NFT price came back to it as creator and fee recipient)`);
console.log(`  explorer https://explorer.testnet.chain.robinhood.com/tx/${res.txHash}`);

mkdirSync("out", { recursive: true });
const file = `out/rehearsal-v2-testnet-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(file, JSON.stringify({ guard, cid: info.cid, startS, txHash: res.txHash, from: receipt.from, block: receipt.blockNumber, blockTimestamp: block.timestamp, blocksBefore, position: receipt.transactionIndex, status: receipt.status, tokenId, holder, timings: t, sends: res.sends, litMs: r.ms }, null, 2) + "\n");
console.log(`Saved to ${file} (out/ is not committed).`);
