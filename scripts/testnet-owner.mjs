// Step 3 of Milestone 3: create the TESTNET-ONLY test owner wallet.
//
// Usage: npm run testnet:owner
//
// The first time, it makes a brand-new random wallet and saves its key in
// .env as TESTNET_OWNER_KEY. The key is never printed. After that it only
// shows the address and its testnet balance, and never replaces the key
// (so testnet ETH and test drops tied to it aren't lost).
//
// Never send mainnet ETH to this address, and never use it for anything real:
// its key sits in a plain file on this computer.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { connect } from "../src/chains.mjs";
import { TESTNET_OWNER_ENV, testnetNet } from "../src/testnet-owner.mjs";

if (!existsSync(".env")) throw new Error("No .env file here. Run this from the mint-guard folder.");
const env = readFileSync(".env", "utf8");
const existing = new RegExp(`^${TESTNET_OWNER_ENV}=(.+)$`, "m").exec(env);

let wallet;
if (existing && existing[1].trim()) {
  try {
    wallet = new ethers.Wallet(existing[1].trim());
  } catch {
    throw new Error(`${TESTNET_OWNER_ENV} in .env is not a valid key. Delete that line yourself and run this again.`);
  }
  console.log(`A test owner already exists in .env (${TESTNET_OWNER_ENV}). Keeping it.`);
} else {
  wallet = ethers.Wallet.createRandom();
  const block = [
    "",
    "# TESTNET ONLY: the Milestone 3 test owner (signs test approvals, creates the",
    "# test drop). Made by `npm run testnet:owner`. Never send mainnet ETH to it.",
    `${TESTNET_OWNER_ENV}=${wallet.privateKey}`,
    "",
  ].join("\n");
  const updated = /^TESTNET_OWNER_KEY=\s*$/m.test(env)
    ? env.replace(/^TESTNET_OWNER_KEY=\s*$/m, `${TESTNET_OWNER_ENV}=${wallet.privateKey}`)
    : `${env.replace(/\n*$/, "\n")}${block}`;
  writeFileSync(".env", updated);
  console.log(`Created a new TESTNET-ONLY test owner and saved its key in .env as ${TESTNET_OWNER_ENV} (not shown).`);
}

const net = testnetNet();
const provider = await connect(net);
const balance = await provider.getBalance(wallet.address);
console.log(`\nTest owner address: ${wallet.address}`);
console.log(`Network:            ${net.name} (chain ID ${net.chainId})`);
console.log(`Balance:            ${ethers.utils.formatEther(balance)} testnet ETH`);
console.log(`Explorer:           ${net.explorer}/address/${wallet.address}`);
if (balance.isZero()) {
  console.log("\nNext: get testnet ETH for this address from https://faucet.testnet.chain.robinhood.com/");
  console.log("(0.01 ETH is plenty for all of Milestone 3.) Then run npm run testnet:owner again to see the balance.");
}
