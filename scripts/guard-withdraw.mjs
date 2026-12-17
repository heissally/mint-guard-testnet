// Step 7c (TESTNET ONLY): the guard sends its ETH back to the owner.
//
// Usage: npm run guard:withdraw            (everything, minus gas)
//        npm run guard:withdraw -- 0.001   (a set amount)
//
// The owner signs a WithdrawApproval tied to the guard wallet's current nonce
// and valid for 10 minutes, so it can be used once. The guard can only ever
// send ETH to the owner. Costs one short Lit run.

import { ethers } from "ethers";
import { runLitAction } from "../src/lit.mjs";
import { loadGuard } from "../src/guard-files.mjs";
import { signApproval, newApprovalId } from "../src/guard.mjs";
import { loadTestnetOwner } from "../src/testnet-owner.mjs";

const CHAIN_ID = 46630;
const owner = await loadTestnetOwner(); // refuses anything but testnet
const provider = owner.provider;
const { code, info } = loadGuard("testnet", owner.address);
if (!info.guard) throw new Error("The guard's address isn't known yet. Run npm run guard:address first.");

const arg = process.argv.slice(2).find((a) => /^[0-9]*\.?[0-9]+$/.test(a));
const amountWei = arg ? ethers.utils.parseEther(arg).toString() : "0"; // "0" = everything minus gas
const [nonce, guardBefore, ownerBefore] = await Promise.all([
  provider.getTransactionCount(info.guard, "pending"),
  provider.getBalance(info.guard),
  provider.getBalance(owner.address),
]);
const approval = {
  guard: info.guard,
  amountWei,
  nonce: String(nonce),
  notAfter: String(Math.floor(Date.now() / 1000) + 600),
  id: newApprovalId(),
};
const signature = await signApproval(owner, CHAIN_ID, "WithdrawApproval", approval);
console.log(`Guard holds ${ethers.utils.formatEther(guardBefore)} testnet ETH. Withdrawing ${arg ? `${arg} ETH` : "everything minus gas"} to the owner (approval tied to nonce ${nonce})...`);

const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: { op: "withdraw", approval, signature } });
const res = r.response && typeof r.response === "object" ? r.response : null;
if (r.hasError || !res) throw new Error(`Lit reported an error or an unexpected answer. Logs: ${String(r.logs).slice(0, 300)}`);
if (!res.ok) throw new Error(`The guard did not withdraw: ${res.reason}`);
await provider.waitForTransaction(res.txHash, 1, 60_000);
const [guardAfter, ownerAfter] = await Promise.all([provider.getBalance(info.guard), provider.getBalance(owner.address)]);
console.log(`Sent ${ethers.utils.formatEther(res.amountWei)} testnet ETH to ${res.to}: ${res.txHash}`);
console.log(`Guard now ${ethers.utils.formatEther(guardAfter)}, owner ${ethers.utils.formatEther(ownerBefore)} -> ${ethers.utils.formatEther(ownerAfter)} testnet ETH.`);
console.log(`Lit run took ${r.ms} ms.`);
