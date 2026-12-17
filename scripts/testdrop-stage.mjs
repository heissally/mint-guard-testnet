// Milestone 5 (TESTNET ONLY): announce a WL stage for the test drop.
//
// Usage: npm run testdrop:stage                  (opens in 60 minutes, lasts 24 hours)
//        npm run testdrop:stage -- --in 15       (opens in 15 minutes)
//        add --max 5 to allow 5 per wallet       (1 to 10; normally 2)
//        add --server to give it to the bot on your server, not the one here
//
// WL stages aren't stored on chain: on mainnet OpenSea's API lists them and
// signs each mint. This is the testnet stand-in for both. It signs the stage
// for the linked wallets with the test owner's key, HERE on your computer, and
// writes data/teststage-testnet.json, which the bot reads. The key isn't in
// that file and never goes to a server. Nothing is sent to the chain.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ethers } from "ethers";
import { NETWORKS } from "../src/chains.mjs";
import { SIGNER_LIMITS, TESTDROP_INFO, TEST_STAGE, presignMints } from "../src/testdrop.mjs";
import { TEST_STAGE_PATH, checkTestStage } from "../src/drop-reader.mjs";
import { loadTestnetOwner } from "../src/testnet-owner.mjs";
import { loadUsers } from "../src/users.mjs";
import { sendStage } from "../src/server-link.mjs";

const args = process.argv.slice(2);
const i = args.indexOf("--in");
const minutes = i === -1 ? 60 : Number(args[i + 1]);
if (!Number.isInteger(minutes) || minutes < 1 || minutes > 7 * 1440) throw new Error("--in must be a whole number of minutes, from 1 to 10080 (7 days).");
const m = args.indexOf("--max");
const maxPerWallet = m === -1 ? TEST_STAGE.maxTotalMintableByWallet : Number(args[m + 1]);
if (!Number.isInteger(maxPerWallet) || maxPerWallet < 1 || maxPerWallet > SIGNER_LIMITS.maxMaxTotalMintableByWallet) throw new Error("--max must be a whole number from 1 to 10.");
const wallets = [...new Set(Object.values(loadUsers()).filter((u) => u.network === "testnet").map((u) => u.wallet))];
if (!wallets.length) throw new Error("No wallet is linked to the bot yet, so there's nobody to sign this stage for. Run npm run bot:link first.");
const startTime = Math.ceil(Date.now() / 60000) * 60 + minutes * 60;
const stage = {
  nftContract: JSON.parse(readFileSync(TESTDROP_INFO, "utf8")).address,
  dropSlug: "mint-guard-test-drop",
  stageIndex: TEST_STAGE.dropStageIndex,
  priceWei: TEST_STAGE.mintPriceWei,
  maxPerWallet,
  startTime,
  endTime: startTime + 86400,
};
stage.presigned = await presignMints(await loadTestnetOwner(), NETWORKS.testnet.chainId, stage, wallets);
const text = JSON.stringify(checkTestStage(stage), null, 2) + "\n";
const toServer = args.includes("--server");
if (toServer) {
  await sendStage(text);
} else {
  mkdirSync(dirname(TEST_STAGE_PATH), { recursive: true });
  writeFileSync(TEST_STAGE_PATH, text);
}
console.log(`Announced a WL stage for the test drop (${toServer ? "a file on your server" : "a local file"}; nothing was sent to the chain):`);
console.log(`  Contract: ${stage.nftContract}`);
console.log(`  Price:    ${ethers.utils.formatEther(stage.priceWei)} ETH each, max ${stage.maxPerWallet} per wallet`);
console.log(`  Opens:    ${new Date(startTime * 1000).toISOString()} (in about ${minutes} min), lasts 24 hours`);
console.log(`  Signed for ${wallets.length} linked wallet(s), on this computer. The signing key stays here.`);
console.log(`In Telegram: /adddrop ${stage.nftContract}`);
