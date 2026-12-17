// Step 5 (TESTNET ONLY): deploy the test drop and set up its signed stage.
//
// Usage: npm run testdrop:deploy            (does nothing if one is already deployed)
//        npm run testdrop:deploy -- --new   (deploy a fresh one anyway)
//
// From the test owner (TESTNET_OWNER_KEY), on Robinhood Chain testnet only:
//   1. compiles contracts/TestDrop.sol with the pinned solc compiler;
//   2. deploys it, pointing at OpenSea's real SeaDrop contract;
//   3. registers in SeaDrop: the test owner as creator (gets paid), as an
//      allowed fee recipient, and as the signer standing in for OpenSea;
//   4. reads SeaDrop back to confirm, and saves the address in out/.
// Costs a few cents' worth of testnet ETH at most (about 0.00003 at today's fees).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { loadTestnetOwner } from "../src/testnet-owner.mjs";
import { SEADROP_ADDRESS } from "../src/seadrop.mjs";
import { compileTestDrop, TESTDROP_ABI, SEADROP_ADMIN_ABI, TESTDROP_INFO, TEST_STAGE, SIGNER_LIMITS, SOLC_VERSION } from "../src/testdrop.mjs";

if (existsSync(TESTDROP_INFO) && !process.argv.includes("--new")) {
  const info = JSON.parse(readFileSync(TESTDROP_INFO, "utf8"));
  console.log(`A test drop is already deployed at ${info.address} (block ${info.block}).`);
  console.log("Nothing to do. Use --new to deploy another one.");
  process.exit(0);
}

const owner = await loadTestnetOwner(); // refuses anything but testnet
const provider = owner.provider;
const fees = async () => {
  const b = await provider.getBlock("latest");
  return { type: 2, maxFeePerGas: b.baseFeePerGas.mul(3), maxPriorityFeePerGas: 0 };
};
console.log(`Test owner: ${owner.address}, ${ethers.utils.formatEther(await owner.getBalance())} testnet ETH`);

// 1. Compile.
const { bytecode } = compileTestDrop();
console.log(`Compiled TestDrop.sol with solc ${SOLC_VERSION} (${(bytecode.length - 2) / 2} bytes).`);

// 2. Deploy.
const factory = new ethers.ContractFactory(TESTDROP_ABI, bytecode, owner);
const drop = await factory.deploy("Mint Guard Test Drop", "MGTEST", TEST_STAGE.maxSupply, SEADROP_ADDRESS, { ...(await fees()), gasLimit: 2_000_000 });
console.log(`Deploying... ${drop.deployTransaction.hash}`);
const deployReceipt = await drop.deployTransaction.wait(1);
if (deployReceipt.status !== 1) throw new Error("The deployment failed.");
console.log(`Deployed at ${drop.address} in block ${deployReceipt.blockNumber}.`);

// 3. Register the signed stage's creator, fee recipient and signer in SeaDrop.
const setup = await drop.setUpSignedStage(owner.address, owner.address, SIGNER_LIMITS, { ...(await fees()), gasLimit: 500_000 });
console.log(`Setting up the signed stage in SeaDrop... ${setup.hash}`);
const setupReceipt = await setup.wait(1);
if (setupReceipt.status !== 1) throw new Error("The SeaDrop setup failed.");

// 4. Read SeaDrop back.
const seadrop = new ethers.Contract(SEADROP_ADDRESS, SEADROP_ADMIN_ABI, provider);
const [signers, payout, feeRecipients, stats] = await Promise.all([
  seadrop.getSigners(drop.address),
  seadrop.getCreatorPayoutAddress(drop.address),
  seadrop.getAllowedFeeRecipients(drop.address),
  drop.getMintStats(owner.address),
]);
const okSetup = signers.includes(owner.address) && payout === owner.address && feeRecipients.includes(owner.address);
console.log(`SeaDrop now lists: signer ${signers.join(", ")}; creator payout ${payout}; fee recipients ${feeRecipients.join(", ")}`);
console.log(`Supply: ${stats[1]} of ${stats[2]} minted.`);
if (!okSetup) throw new Error("SeaDrop doesn't show the expected setup. Paste this output back.");

mkdirSync("out", { recursive: true });
writeFileSync(TESTDROP_INFO, JSON.stringify({
  address: drop.address,
  block: deployReceipt.blockNumber,
  deployTx: drop.deployTransaction.hash,
  setupTx: setup.hash,
  owner: owner.address,
  stage: TEST_STAGE,
  deployedAt: new Date().toISOString(),
}, null, 2) + "\n");
console.log(`\nTest drop ready. Saved to ${TESTDROP_INFO} (out/ is not committed).`);
console.log(`Explorer: https://explorer.testnet.chain.robinhood.com/address/${drop.address}`);
