// Landing test (TESTNET only): are Robinhood Chain's block timestamps behind
// real time, or is the public RPC just slow to show new blocks?
//
// Usage: npm run landingtest
//
// It runs lit-actions/landingtest.js inside Lit, which signs 20 "send 0 ETH to
// myself" transactions with your dev wallet (PKP_ADDRESS) and sends them to
// the TESTNET sequencer 100 ms apart, noting the real time of each. This
// script then reads which block each one landed in and that block's
// timestamp, and works out how far the chain's clock is from real time.
//
// Cost: one Lit run of about 5 to 6 seconds (about $0.05 to $0.06) and at
// most 0.000012 testnet ETH in gas. No mainnet, no real money.

import { writeFileSync, mkdirSync } from "node:fs";
import { ethers } from "ethers";
import { readActionCode } from "../src/load-action.mjs";
import { runLitAction } from "../src/lit.mjs";
import { NETWORKS, connect, requirePkpAddress } from "../src/chains.mjs";
import { estimateChainLag } from "../src/landing.mjs";

const ACTION_FILE = "lit-actions/landingtest.js";
const net = { ...NETWORKS.testnet, rpcUrl: process.env.RPC_URL_TESTNET || NETWORKS.testnet.defaultRpc };
const pkp = requirePkpAddress();
const sign = (ms) => (ms >= 0 ? `+${ms}` : `${ms}`);
const clock = (ms) => new Date(ms).toISOString().slice(11, 23);

// 1. Before: the wallet must have a little testnet ETH and no stuck transactions.
const provider = await connect(net);
const [balance, latestNonce, pendingNonce] = await Promise.all([
  provider.getBalance(pkp),
  provider.getTransactionCount(pkp, "latest"),
  provider.getTransactionCount(pkp, "pending"),
]);
console.log(`Network: ${net.name} (chain ID ${net.chainId})`);
console.log(`Wallet:  ${pkp}, balance ${ethers.utils.formatEther(balance)} ETH, nonce ${latestNonce}`);
if (pendingNonce !== latestNonce) throw new Error(`The wallet has ${pendingNonce - latestNonce} transaction(s) still pending. Wait for them, then try again.`);
const needed = ethers.BigNumber.from(20 * 30000).mul("20000000");
if (balance.lt(needed)) throw new Error(`The wallet needs at least ${ethers.utils.formatEther(needed)} testnet ETH. Use the faucet first.`);

// 2. Lit signs and sends.
console.log("\nRunning the landing test inside Lit (signs and sends 20 testnet transactions)...");
const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code: readActionCode(ACTION_FILE), jsParams: { pkpId: pkp } });
const res = r.response && typeof r.response === "object" ? r.response : null;
if (r.hasError || !res) throw new Error(`Lit reported an error or an unexpected answer. Logs: ${r.logs}`);
if (!res.ok) throw new Error(`The action refused: ${res.reason}`);
console.log(`Lit run took ${r.ms} ms (${res.version}, ${res.requestsUsed} requests).`);
console.log(res.realTimeWarning
  ? `WARNING: ${res.realTimeWarning}`
  : `Lit's clock vs real time: ${sign(res.litAheadMs)} ms (real time pinned to +/- ${res.realTimePlusMinusMs} ms)`);
const accepted = res.sends.filter((s) => s.accepted);
console.log(`Sent ${res.sends.length}, accepted by the sequencer ${accepted.length}.`);
for (const s of res.sends.filter((x) => !x.accepted)) console.log(`  nonce ${s.nonce} not accepted: ${s.error}`);

// 3. Where did each one land?
console.log("\nWaiting for receipts...");
const receipts = await Promise.all(accepted.map((s) => provider.waitForTransaction(s.hash, 1, 60_000).catch(() => null)));
const blockTimes = new Map();
const rows = [];
for (let i = 0; i < accepted.length; i++) {
  const s = accepted[i];
  const rc = receipts[i];
  if (!rc) {
    rows.push({ ...s, missing: true });
    continue;
  }
  if (!blockTimes.has(rc.blockNumber)) blockTimes.set(rc.blockNumber, (await provider.getBlock(rc.blockNumber)).timestamp);
  const blockTs = blockTimes.get(rc.blockNumber);
  rows.push({ ...s, block: rc.blockNumber, blockTs, status: rc.status, offsetMs: s.sentRealMs - blockTs * 1000 });
}

console.log("\n  nonce  reached sequencer (real)  block       block stamped  real minus stamped second");
for (const row of rows) {
  if (row.missing) {
    console.log(`  ${String(row.nonce).padEnd(5)}  ${clock(row.sentRealMs)}               no receipt within 60 s`);
    continue;
  }
  console.log(`  ${String(row.nonce).padEnd(5)}  ${clock(row.sentRealMs)}               ${String(row.block).padEnd(10)}  ${new Date(row.blockTs * 1000).toISOString().slice(11, 19)}       ${sign(row.offsetMs)} ms${row.status === 1 ? "" : "  (FAILED)"}`);
}

// 4. The answer.
const lag = estimateChainLag(rows);
console.log("\nResult:");
if (!lag) {
  console.log("  Not enough landed transactions to say anything.");
} else {
  console.log(`  The chain's clock is behind real time by between ${sign(lag.atLeastMs)} and ${sign(lag.atMostMs)} ms (from ${lag.count} transactions).`);
  console.log(lag.consistent
    ? "  (Negative would mean the chain is ahead. A window around 0 means blocks are stamped with real time.)"
    : "  The numbers don't fit one steady offset: the chain's clock may wobble. Paste this output back.");
}

// 5. Afterwards: nothing should be left pending.
const after = await provider.getTransactionCount(pkp, "pending");
const done = await provider.getTransactionCount(pkp, "latest");
console.log(after === done ? `\nWallet nonce is now ${done}, nothing pending.` : `\nNOTE: ${after - done} transaction(s) still pending. They should land or drop shortly.`);

mkdirSync("out", { recursive: true });
const file = `out/landingtest-testnet-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(file, JSON.stringify({ litAheadMs: res.litAheadMs, realTimePlusMinusMs: res.realTimePlusMinusMs, rows, lag }, null, 2));
console.log(`Saved the details to ${file} (out/ is not committed).`);
