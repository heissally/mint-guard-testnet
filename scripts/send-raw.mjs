// Milestone 1, step B: SEND the transaction that Lit already signed.
//
// Usage: npm run probe:send                              (newest testnet probe)
//        npm run probe:send -- --network mainnet --yes   (mainnet needs --yes)
//        npm run probe:send -- out/probe-testnet-....json
//
// This script never talks to Lit and never sees a key. It only takes the
// signed transaction from the out/ folder and hands it to the chain.

import { readdirSync, readFileSync } from "node:fs";
import { ethers } from "ethers";
import { getNetwork, connect, gwei } from "../src/chains.mjs";

const net = getNetwork(process.argv);
const file = process.argv.slice(2).find((a) => a.endsWith(".json")) || newestProbe(net.key);
const saved = JSON.parse(readFileSync(file, "utf8"));
console.log(`Network: ${net.name} (chain ID ${net.chainId})`);
console.log(`File:    ${file}`);

if (net.key === "mainnet" && !process.argv.includes("--yes")) {
  console.log("This is MAINNET (real ETH for gas). Run again with --yes if you mean it.");
  process.exit(1);
}

// Re-check the transaction before sending anything.
const tx = ethers.utils.parseTransaction(saved.signedTx);
if (tx.chainId !== net.chainId) throw new Error(`This transaction is for chain ${tx.chainId}, not ${net.chainId}.`);
if (tx.to !== tx.from || !tx.value.isZero() || tx.data !== "0x") {
  throw new Error("This is not a 0 ETH send-to-self. Refusing to send it.");
}

const provider = await connect(net);
const pending = await provider.getTransactionCount(tx.from, "pending");
if (pending > tx.nonce) {
  throw new Error(`Nonce ${tx.nonce} is already used (the wallet is at ${pending}). Run npm run probe:sign again.`);
}
if (pending < tx.nonce) {
  throw new Error(`The wallet is at nonce ${pending}, this transaction has ${tx.nonce}. It would wait in line. Sign again.`);
}
const balance = await provider.getBalance(tx.from);
const maxCost = tx.gasLimit.mul(tx.maxFeePerGas);
console.log(`Wallet:  ${tx.from}, balance ${ethers.utils.formatEther(balance)} ETH`);
if (balance.lt(maxCost)) {
  throw new Error(`The wallet needs at least ${ethers.utils.formatEther(maxCost)} ETH for gas. Fund it first.`);
}

console.log("\nSending...");
const sentAt = performance.now();
const hash = await provider.send("eth_sendRawTransaction", [saved.signedTx]);
const acceptedMs = Math.round(performance.now() - sentAt);
console.log(`RPC accepted it in ${acceptedMs} ms. Hash: ${hash}`);
console.log(`Explorer: ${net.explorer}/tx/${hash}`);

const receipt = await provider.waitForTransaction(hash, 1, 120000);
const totalMs = Math.round(performance.now() - sentAt);
if (!receipt) throw new Error("No receipt after 2 minutes. Check the explorer link above.");

const price = receipt.effectiveGasPrice || tx.maxFeePerGas;
const fee = receipt.gasUsed.mul(price);
console.log(`\n${receipt.status === 1 ? "SUCCESS" : "FAILED"} in block ${receipt.blockNumber}, ${totalMs} ms after sending`);
console.log(`Gas used ${receipt.gasUsed} at ${gwei(price)} gwei = ${ethers.utils.formatEther(fee)} ETH`);

function newestProbe(networkKey) {
  const files = readdirSync("out")
    .filter((f) => f.startsWith(`probe-${networkKey}-`) && f.endsWith(".json"))
    .sort();
  if (!files.length) throw new Error(`No signed ${networkKey} probe in out/. Run npm run probe:sign first.`);
  return `out/${files[files.length - 1]}`;
}
