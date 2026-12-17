// Milestone 1, step A: ask Lit to SIGN a harmless transaction. Nothing is sent.
//
// Usage: npm run probe:sign                      (testnet)
//        npm run probe:sign -- --network mainnet
//
// What it does:
// 1. Reads your PKP wallet's next nonce and the current gas price from the chain.
// 2. Sends lit-actions/probe.js to Lit with those numbers.
// 3. Lit checks them, signs a "send 0 ETH to myself" transaction, and returns it.
// 4. We check the signed transaction ourselves and save it to the out/ folder.
// Sending it is a separate step (npm run probe:send) on purpose: this is the
// "sign early, fire late" design from the first plan.

import { mkdirSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { readActionCode } from "../src/load-action.mjs";
import { runLitAction } from "../src/lit.mjs";
import { getNetwork, connect, requirePkpAddress, gwei } from "../src/chains.mjs";

const ACTION_FILE = "lit-actions/probe.js";
const MAX_TOTAL_GAS_COST_WEI = ethers.BigNumber.from("100000000000000"); // same cap as the action

const net = getNetwork(process.argv);
const pkp = requirePkpAddress();
console.log(`Network: ${net.name} (chain ID ${net.chainId})`);
console.log(`Wallet:  ${pkp}`);

const provider = await connect(net);

// 1. Nonce and gas settings, read from the chain.
const nonce = await provider.getTransactionCount(pkp, "pending");
const block = await provider.getBlock("latest");
if (!block.baseFeePerGas) {
  throw new Error("The chain did not report a base fee, so EIP-1559 may not be supported. Paste this output back.");
}
const baseFee = block.baseFeePerGas;
// Pay at most twice today's base fee. On a first-come-first-served chain a tip
// does not get you ahead, so the tip is 0.
const maxFeePerGas = baseFee.mul(2);
const maxPriorityFeePerGas = ethers.BigNumber.from(0);

let gasEstimate;
try {
  gasEstimate = await provider.estimateGas({ from: pkp, to: pkp, value: 0 });
} catch (err) {
  throw new Error(`The RPC could not estimate gas for a 0 ETH send-to-self: ${err.message}`);
}
// 20% headroom on top of the estimate.
const gasLimit = gasEstimate.mul(12).div(10);
const maxCost = gasLimit.mul(maxFeePerGas);

console.log(`Nonce:   ${nonce}`);
console.log(`Gas:     estimate ${gasEstimate}, limit ${gasLimit}, base fee ${gwei(baseFee)} gwei, max fee ${gwei(maxFeePerGas)} gwei`);
console.log(`Most this can cost: ${ethers.utils.formatEther(maxCost)} ETH`);
if (maxCost.gt(MAX_TOTAL_GAS_COST_WEI)) {
  console.log("Warning: that is above the action's 0.0001 ETH cap, so Lit should refuse. Paste this output back.");
}

// 2. Ask Lit to check and sign.
const code = readActionCode(ACTION_FILE);
const jsParams = {
  pkpId: pkp,
  chainId: net.chainId,
  nonce,
  gasLimit: gasLimit.toString(),
  maxFeePerGas: maxFeePerGas.toString(),
  maxPriorityFeePerGas: maxPriorityFeePerGas.toString(),
};
console.log("\nAsking Lit to sign...");
const { response, logs, hasError, ms } = await runLitAction({
  usageKey: process.env.LIT_USAGE_KEY,
  code,
  jsParams,
});
console.log(`Lit answered in ${ms} ms`);
if (hasError) console.log(`Lit reported an error. Logs:\n${logs}`);

const answer = typeof response === "string" ? safeJson(response) : response;
if (!answer || answer.ok !== true) {
  console.log("Lit REFUSED or failed:", JSON.stringify(answer, null, 2));
  process.exit(1);
}

// 3. Check the signed transaction ourselves. Never trust, always verify.
const tx = ethers.utils.parseTransaction(answer.signedTx);
const problems = [];
if (tx.from !== pkp) problems.push(`signed by ${tx.from}, expected ${pkp}`);
if (tx.to !== pkp) problems.push(`recipient is ${tx.to}, expected the wallet itself`);
if (tx.chainId !== net.chainId) problems.push(`chain ID is ${tx.chainId}`);
if (!tx.value.isZero()) problems.push(`value is ${tx.value}`);
if (tx.data !== "0x") problems.push("transaction has contract data");
if (tx.nonce !== nonce) problems.push(`nonce is ${tx.nonce}, expected ${nonce}`);
if (problems.length) {
  console.log("The signed transaction does NOT match what we asked for. Do not send it.");
  for (const p of problems) console.log(` - ${p}`);
  process.exit(1);
}

// 4. Save it for the send step.
mkdirSync("out", { recursive: true });
const file = `out/probe-${net.key}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(
  file,
  JSON.stringify(
    {
      network: net.key,
      chainId: net.chainId,
      from: tx.from,
      nonce: tx.nonce,
      txHash: tx.hash,
      signedTx: answer.signedTx,
      actionVersion: answer.version,
      litMs: ms,
      signedAt: new Date().toISOString(),
    },
    null,
    2,
  ),
);

console.log("\nSigned by Lit and checked locally:");
console.log(`  from = to = ${tx.from}`);
console.log(`  value 0 ETH, no data, chain ID ${tx.chainId}, nonce ${tx.nonce}, type ${tx.type}`);
console.log(`  tx hash ${tx.hash}`);
console.log(`Saved to ${file}. It has NOT been sent.`);

const balance = await provider.getBalance(pkp);
if (balance.lt(maxCost)) {
  console.log(`\nNote: the wallet holds ${ethers.utils.formatEther(balance)} ETH. Fund it before sending.`);
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, reason: text };
  }
}
