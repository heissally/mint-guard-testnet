// Milestone 5, step 5 (TESTNET ONLY): the test owner sends a little testnet ETH
// to a WL wallet that has a v2 guard, so the wallet can pay for a test mint.
//
// Usage: npm run guard2:fund -- --owner 0x…                  (sends 0.002 testnet ETH)
//        npm run guard2:fund -- --owner 0x… --amount 0.003   (at most 0.005)
//
// Sends from TESTNET_OWNER_KEY, on Robinhood Chain testnet only, after you type
// yes. The wallet must be one whose v2 guard is set up here (its key blob was
// checked by guard2:key). It goes to the WALLET, never to the guard id, which
// isn't a wallet.

import { ethers } from "ethers";
import { guardOwner, loadGuardV2 } from "../src/guard-v2-files.mjs";
import { loadTestnetOwner } from "../src/testnet-owner.mjs";
import { ask } from "../src/prompt.mjs";

const MAX_ETH = "0.005";
const eth = ethers.utils.formatEther;

async function main(args) {
  const { owner: to, isTestOwner } = guardOwner(args);
  if (isTestOwner) throw new Error("Say which wallet to fund: --owner <wallet address>.");
  const { info } = loadGuardV2("testnet", to);
  if (info.owner !== to || info.chainId !== 46630) throw new Error("That guard's saved settings don't match this wallet. Stopping.");
  if (!info.wrapped || !info.checkedAt) throw new Error("That wallet's guard has no key set up yet. Run npm run guard2:key first.");
  const text = args.includes("--amount") ? args[args.indexOf("--amount") + 1] : "0.002";
  if (!/^[0-9]{0,3}\.?[0-9]{1,18}$/.test(text || "")) throw new Error("--amount must be an amount of testnet ETH, like 0.002");
  const amount = ethers.utils.parseEther(text);
  if (amount.isZero() || amount.gt(ethers.utils.parseEther(MAX_ETH))) throw new Error(`Send more than 0 and at most ${MAX_ETH} testnet ETH.`);

  const from = await loadTestnetOwner(); // refuses anything but testnet
  if (from.address === to) throw new Error("That is the test owner itself.");
  const provider = from.provider;
  const [have, before, latest] = await Promise.all([from.getBalance(), provider.getBalance(to), provider.getBlock("latest")]);
  // Pay at most 3x the current base fee, no tip (Robinhood Chain ignores tips).
  const gasLimit = 50000;
  const maxFeePerGas = latest.baseFeePerGas.mul(3);
  if (have.lt(amount.add(maxFeePerGas.mul(gasLimit)))) throw new Error(`The test owner has only ${eth(have)} testnet ETH, not enough for ${text} plus gas.`);

  console.log("Robinhood Chain testnet (46630)");
  console.log(`  From (test owner): ${from.address}, has ${eth(have)} ETH`);
  console.log(`  To (WL wallet):    ${to}, has ${eth(before)} ETH`);
  console.log(`  Amount:            ${eth(amount)} testnet ETH, plus at most ${eth(maxFeePerGas.mul(gasLimit))} gas`);
  if ((await ask("Send it? Type yes to continue: ")).trim().toLowerCase() !== "yes") {
    console.log("Nothing was sent.");
    return;
  }
  const tx = await from.sendTransaction({ to, value: amount, type: 2, gasLimit, maxFeePerGas, maxPriorityFeePerGas: 0 });
  console.log(`Sent: ${tx.hash}`);
  const receipt = await tx.wait(1);
  console.log(`Done in block ${receipt.blockNumber}. ${to} now has ${eth(await provider.getBalance(to))} testnet ETH.`);
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  // ethers' own messages are long; its "reason" is the short one.
  console.error(err.reason || err.message);
  if (err.transactionHash) console.error(`Look it up before trying again: https://explorer.testnet.chain.robinhood.com/tx/${err.transactionHash}`);
  process.exitCode = 1;
}
