// The key question before Milestone 3: can we get a drop's mint transaction
// BEFORE the stage opens, so Lit can pre-sign it?
//
// Usage: npm run opensea:drop -- <slug>
//        npm run opensea:drop -- <slug> --minter 0x...   (default: PKP_ADDRESS)
//
// Read-only. It asks OpenSea's official API for the drop and for a mint
// transaction, and reads SeaDrop's settings from the chain. It never signs or
// sends anything, so nothing is minted and nothing is spent.

import { ethers } from "ethers";
import { opensea, stagePrice, ROBINHOOD_CHAIN_SLUG } from "../src/opensea.mjs";
import { getNetwork, connect } from "../src/chains.mjs";
import { SEADROP_ADDRESS, SEADROP_ABI, seadropInterface } from "../src/seadrop.mjs";

const args = process.argv.slice(2);
const slug = args.find((a) => !a.startsWith("--") && !/^0x[0-9a-fA-F]{40}$/.test(a));
if (!slug) throw new Error("Give a drop slug, for example: npm run opensea:drop -- some-collection");
const minterArg = args.indexOf("--minter");
const minter = ethers.utils.getAddress(minterArg !== -1 ? args[minterArg + 1] : process.env.PKP_ADDRESS || "");
const fmt = (wei) => ethers.utils.formatUnits(wei, 18);
const utc = (iso) => (iso ? iso.replace(/\.\d+Z$/, "Z") : "?");

// 1. The drop, as OpenSea describes it.
const { status, body: drop } = await opensea(`/drops/${encodeURIComponent(slug)}`);
if (status !== 200) {
  console.log(`OpenSea could not find that drop (HTTP ${status}): ${JSON.stringify(drop).slice(0, 300)}`);
  process.exit(1);
}
console.log(`Drop:      ${drop.collection_name} (slug ${drop.collection_slug})`);
console.log(`Chain:     ${drop.chain}${drop.chain === ROBINHOOD_CHAIN_SLUG ? "" : "  <- NOT Robinhood Chain"}`);
console.log(`Contract:  ${drop.contract_address}, type ${drop.drop_type}, supply ${drop.max_supply ?? "?"}`);
console.log(`Minting now: ${drop.is_minting ? "YES" : "no"}, OpenSea fee ${drop.fee_bps / 100}%`);

const stages = [...(drop.stages || [])].sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
console.log("\nStages (sorted by start time):");
for (const s of stages) {
  const list = s.allowlist_wallet_count != null ? `, allowlist of ${s.allowlist_wallet_count} wallets` : "";
  console.log(`- ${s.stage_type}${s.label ? ` "${s.label}"` : ""}: ${utc(s.start_time)} to ${utc(s.end_time)}, ${stagePrice(s, ethers.utils.formatUnits)}, max ${s.max_per_wallet} per wallet${list}`);
}
const publicStage = stages.find((s) => s.stage_type === "public_sale");
if (!publicStage) console.log("No public_sale stage: this drop is allowlist-only, which Mint Guard v1 doesn't cover.");

// 2. For SeaDrop v1 drops: does the chain already hold the public stage's settings?
let ownMintPublic = null;
if (drop.chain === ROBINHOOD_CHAIN_SLUG && String(drop.drop_type).startsWith("seadrop_v1")) {
  const provider = await connect(getNetwork(["--network", "mainnet"]));
  const seadrop = new ethers.Contract(SEADROP_ADDRESS, SEADROP_ABI, provider);
  const pd = await seadrop.getPublicDrop(drop.contract_address);
  const fees = await seadrop.getAllowedFeeRecipients(drop.contract_address);
  console.log("\nOn-chain public stage in SeaDrop:");
  console.log(`  ${new Date(pd.startTime * 1000).toISOString()} to ${new Date(pd.endTime * 1000).toISOString()}, price ${fmt(pd.mintPrice)} ETH, max ${pd.maxTotalMintableByWallet} per wallet`);
  if (publicStage) {
    const same =
      pd.startTime === Date.parse(publicStage.start_time) / 1000 &&
      pd.mintPrice.toString() === String(publicStage.price) &&
      String(pd.maxTotalMintableByWallet) === String(publicStage.max_per_wallet);
    console.log(same
      ? "  MATCHES OpenSea's public_sale stage: we can build this mint ourselves, before it opens."
      : "  Does NOT match OpenSea's public_sale stage (yet). Paste this output back.");
  }
  if (fees.length) {
    // The public mint is fully public information: contract, fee recipient, quantity.
    ownMintPublic = seadropInterface.encodeFunctionData("mintPublic", [drop.contract_address, fees[0], ethers.constants.AddressZero, 1]);
  }
}

// 3. Ask OpenSea to build a mint transaction right now, for 1 NFT.
console.log(`\nAsking OpenSea to build a mint for ${minter} (nothing is sent)...`);
const t0 = performance.now();
const built = await opensea(`/drops/${encodeURIComponent(slug)}/mint`, {
  method: "POST",
  body: { minter, quantity: 1, skip_balance_check: true },
});
const ms = Math.round(performance.now() - t0);
if (built.status !== 200) {
  const code = built.body.code || "no code";
  console.log(`OpenSea answered HTTP ${built.status}, code ${code}, in ${ms} ms:`);
  console.log(`  ${JSON.stringify(built.body.errors || built.body).slice(0, 300)}`);
  if (code === "NOT_MINTING") console.log("  -> As documented: no mint data until a stage is open.");
  process.exit(0);
}

const tx = built.body;
console.log(`OpenSea built it in ${ms} ms, for stage "${tx.stage_type}" (${utc(tx.stage_start_time)} to ${utc(tx.stage_end_time)})`);
console.log(`  to ${tx.to}, value ${fmt(tx.value)} ETH, ${(tx.data.length - 2) / 2} bytes of data`);
if (tx.to.toLowerCase() === SEADROP_ADDRESS.toLowerCase()) {
  const call = seadropInterface.parseTransaction({ data: tx.data, value: tx.value });
  console.log(`  function ${call.name}: nftContract ${call.args.nftContract}, feeRecipient ${call.args.feeRecipient}, minterIfNotPayer ${call.args.minterIfNotPayer}, quantity ${call.args.quantity}`);
  if (call.args.mintParams && call.args.mintParams.startTime) {
    const p = call.args.mintParams;
    console.log(`  signed stage: price ${fmt(p.mintPrice)} ETH, ${new Date(p.startTime.toNumber() * 1000).toISOString()} to ${new Date(p.endTime.toNumber() * 1000).toISOString()}, stage index ${p.dropStageIndex}`);
  }
  if (ownMintPublic && call.name === "mintPublic") {
    console.log(ownMintPublic === tx.data
      ? "  Our own mintPublic data is IDENTICAL to OpenSea's."
      : "  Our own mintPublic data DIFFERS from OpenSea's. Paste this output back.");
  }
} else {
  console.log("  Target is not SeaDrop v1. Paste this output back so we can look at it.");
}
