// Milestone 2: read how an OpenSea drop on Robinhood Chain is set up and how
// it actually minted. Read-only: it sends nothing and spends nothing.
//
// Usage: npm run drop:inspect -- 0xNFTCONTRACT --network mainnet
//        npm run drop:inspect -- 0xNFTCONTRACT --network mainnet --blocks 40000000
//
// --blocks is how far back to look for mints (default 30,000,000 blocks,
// about 35 days at ~10 blocks per second).

import { ethers } from "ethers";
import { getNetwork, connect } from "../src/chains.mjs";
import { SEADROP_ADDRESS, SEADROP_ABI, NFT_ABI, seadropInterface, mintFunctionName, cloneTarget } from "../src/seadrop.mjs";

const MAX_LOG_RANGE = 9_999_999; // the public RPC refuses log searches over 10,000,000 blocks

const args = process.argv.slice(2);
const address = args.find((a) => /^0x[0-9a-fA-F]{40}$/.test(a));
if (!address) throw new Error("Give the NFT contract address, for example: npm run drop:inspect -- 0x... --network mainnet");
const nft = ethers.utils.getAddress(address);
const blocksArg = args.indexOf("--blocks");
const lookback = blocksArg !== -1 ? Number(args[blocksArg + 1]) : 30_000_000;

const net = getNetwork(process.argv);
const provider = await connect(net);
const utc = (seconds) => new Date(Number(seconds) * 1000).toISOString().replace(".000Z", "Z");
const eth = (wei) => `${ethers.utils.formatEther(wei)} ETH`;

console.log(`Network:  ${net.name}`);
console.log(`Contract: ${nft}`);

// 1. What is this contract?
const code = await provider.getCode(nft);
if (code === "0x") throw new Error("There is no contract at this address on this network.");
const impl = cloneTarget(code);
console.log(impl ? `Type:     a clone (EIP-1167) of ${impl}` : `Type:     a full contract (${(code.length - 2) / 2} bytes)`);

const token = new ethers.Contract(nft, NFT_ABI, provider);
const read = async (fn) => {
  try {
    return await token[fn]();
  } catch {
    return null;
  }
};
const [name, symbol, totalSupply, maxSupply, owner] = await Promise.all(
  ["name", "symbol", "totalSupply", "maxSupply", "owner"].map(read),
);
console.log(`Name:     ${name} (${symbol})`);
console.log(`Minted:   ${totalSupply ?? "?"} of ${maxSupply ?? "?"}${totalSupply && maxSupply && totalSupply.eq(maxSupply) ? "  -> SOLD OUT" : ""}`);
console.log(`Owner:    ${owner ?? "?"}`);

// 2. Is it an OpenSea SeaDrop drop, and what does SeaDrop store for it?
const seadrop = new ethers.Contract(SEADROP_ADDRESS, SEADROP_ABI, provider);
console.log(`\nSeaDrop (${SEADROP_ADDRESS}) settings for this contract:`);
try {
  const pd = await seadrop.getPublicDrop(nft);
  const [fees, signers, payers, payout, root] = await Promise.all([
    seadrop.getAllowedFeeRecipients(nft),
    seadrop.getSigners(nft),
    seadrop.getPayers(nft),
    seadrop.getCreatorPayoutAddress(nft),
    seadrop.getAllowListMerkleRoot(nft),
  ]);
  console.log(`  Public stage:   ${utc(pd.startTime)} to ${utc(pd.endTime)}, price ${eth(pd.mintPrice)}, max ${pd.maxTotalMintableByWallet} per wallet, OpenSea fee ${pd.feeBps / 100}%`);
  console.log(`  Fee recipients: ${fees.join(", ") || "none"}${pd.restrictFeeRecipients ? " (restricted to this list)" : ""}`);
  console.log(`  Signers:        ${signers.join(", ") || "none"}  <- these sign each "signed mint"`);
  console.log(`  Allowed payers: ${payers.join(", ") || "none"}  <- only these may pay for someone else`);
  console.log(`  Creator payout: ${payout}`);
  console.log(`  Allowlist root: ${/^0x0+$/.test(root) ? "none" : root}`);
} catch (err) {
  console.log(`  Could not read SeaDrop settings (maybe not a SeaDrop drop): ${err.reason || err.message}`);
}

// 3. How did it actually mint? Read SeaDrop's mint events for this contract.
const latest = await provider.getBlockNumber();
const from = Math.max(0, latest - lookback);
console.log(`\nSearching blocks ${from} to ${latest} for mints...`);
const topic = seadropInterface.getEventTopic("SeaDropMint");
const logs = [];
for (let a = from; a <= latest; a += MAX_LOG_RANGE + 1) {
  const b = Math.min(a + MAX_LOG_RANGE, latest);
  logs.push(
    ...(await provider.getLogs({
      address: SEADROP_ADDRESS,
      topics: [topic, ethers.utils.hexZeroPad(nft, 32)],
      fromBlock: a,
      toBlock: b,
    })),
  );
}
if (!logs.length) {
  console.log("No SeaDrop mints found in that range. Try a larger --blocks number.");
  process.exit(0);
}

// Group by stage.
const stages = new Map();
for (const log of logs) {
  const ev = seadropInterface.parseLog(log).args;
  const key = ev.dropStageIndex.toNumber();
  if (!stages.has(key)) stages.set(key, { txs: 0, nfts: 0, prices: new Set(), payerNotMinter: 0, first: log, last: log });
  const s = stages.get(key);
  s.txs += 1;
  s.nfts += ev.quantityMinted.toNumber();
  s.prices.add(eth(ev.unitMintPrice));
  if (ev.payer.toLowerCase() !== ev.minter.toLowerCase()) s.payerNotMinter += 1;
  s.last = log;
}

console.log(`Found ${logs.length} mint transactions, ${[...stages.values()].reduce((n, s) => n + s.nfts, 0)} NFTs.\n`);
for (const [index, s] of [...stages.entries()].sort((x, y) => x[0] - y[0])) {
  const [firstBlock, lastBlock, firstTx] = await Promise.all([
    provider.getBlock(s.first.blockNumber),
    provider.getBlock(s.last.blockNumber),
    provider.getTransaction(s.first.transactionHash),
  ]);
  const seconds = lastBlock.timestamp - firstBlock.timestamp;
  const blocks = s.last.blockNumber - s.first.blockNumber + 1;
  console.log(`Stage ${index}${index === 0 ? " (public)" : ""}:`);
  console.log(`  ${s.nfts} NFTs in ${s.txs} transactions, price ${[...s.prices].join(" / ")}, function ${mintFunctionName(firstTx.data)}`);
  console.log(`  first mint ${utc(firstBlock.timestamp)} (block ${s.first.blockNumber}), last ${utc(lastBlock.timestamp)} (block ${s.last.blockNumber})`);
  console.log(`  spread over ${blocks} blocks and ${seconds} seconds${s.payerNotMinter ? `; ${s.payerNotMinter} paid by someone else` : ""}`);
}
