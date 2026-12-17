// Step 4d (TESTNET ONLY): the test owner sends a little testnet ETH to the guard.
//
// Usage: npm run guard:fund                 (sends 0.002 testnet ETH)
//        npm run guard:fund -- 0.003        (at most 0.005)
//
// Sends only to the guard wallet that Lit reported (npm run guard:address),
// only on Robinhood Chain testnet, and at most 0.005 testnet ETH.

import { ethers } from "ethers";
import { loadTestnetOwner } from "../src/testnet-owner.mjs";
import { loadGuard } from "../src/guard-files.mjs";

const MAX_ETH = "0.005";
const arg = process.argv.slice(2).find((a) => /^[0-9]*\.?[0-9]+$/.test(a));
const amount = ethers.utils.parseEther(arg || "0.002");
if (amount.isZero() || amount.gt(ethers.utils.parseEther(MAX_ETH))) throw new Error(`Send more than 0 and at most ${MAX_ETH} testnet ETH.`);

const owner = await loadTestnetOwner(); // refuses anything but testnet
const { info } = loadGuard("testnet", owner.address);
if (!info.guard) throw new Error("The guard's address isn't known yet. Run npm run guard:address first.");
const [chain, ownerBalance, guardBefore] = await Promise.all([
  owner.provider.getNetwork(),
  owner.getBalance(),
  owner.provider.getBalance(info.guard),
]);
if (chain.chainId !== 46630) throw new Error("Not Robinhood Chain testnet. Stopping.");

console.log(`From (test owner): ${owner.address}, ${ethers.utils.formatEther(ownerBalance)} testnet ETH`);
console.log(`To (guard):        ${info.guard}, ${ethers.utils.formatEther(guardBefore)} testnet ETH`);
console.log(`Sending ${ethers.utils.formatEther(amount)} testnet ETH...`);
// Pay at most 3x the current base fee, no tip (Robinhood Chain ignores tips).
const latest = await owner.provider.getBlock("latest");
const tx = await owner.sendTransaction({
  to: info.guard,
  value: amount,
  type: 2,
  gasLimit: 50000,
  maxFeePerGas: latest.baseFeePerGas.mul(3),
  maxPriorityFeePerGas: 0,
});
const receipt = await tx.wait(1);
const guardAfter = await owner.provider.getBalance(info.guard);
console.log(`${receipt.status === 1 ? "Done" : "FAILED"} in block ${receipt.blockNumber}: ${tx.hash}`);
console.log(`Guard balance now: ${ethers.utils.formatEther(guardAfter)} testnet ETH`);
