// Read-only health check of Robinhood Chain and your PKP wallet.
// Sends nothing and spends nothing.
//
// Usage: npm run chain                      (testnet)
//        npm run chain -- --network mainnet
//
// It also answers two open questions from the plan by looking at real data:
// does the chain use EIP-1559 (a base fee), and how do block timestamps behave?

import { ethers } from "ethers";
import { getNetwork, connect, gwei } from "../src/chains.mjs";

const net = getNetwork(process.argv);
console.log(`Network: ${net.name}`);
console.log(`RPC:     ${net.rpcUrl}`);

const provider = await connect(net);
console.log(`Chain ID reported by the RPC: ${net.chainId} (matches)`);

// RPC speed from this computer: 5 tiny requests, take the middle one.
const times = [];
for (let i = 0; i < 5; i++) {
  const t = performance.now();
  await provider.send("eth_blockNumber", []);
  times.push(performance.now() - t);
}
times.sort((a, b) => a - b);
console.log(`RPC round trip from here: ~${Math.round(times[2])} ms`);

// Gas.
const latest = await provider.getBlock("latest");
console.log(`\nLatest block: ${latest.number} at ${new Date(latest.timestamp * 1000).toISOString()}`);
if (latest.baseFeePerGas) {
  console.log(`Base fee: ${gwei(latest.baseFeePerGas)} gwei  -> EIP-1559 (type 2) is supported`);
} else {
  console.log("No base fee reported -> EIP-1559 may NOT be supported");
}
console.log(`eth_gasPrice: ${gwei(await provider.getGasPrice())} gwei`);
try {
  const tip = await provider.send("eth_maxPriorityFeePerGas", []);
  console.log(`eth_maxPriorityFeePerGas: ${gwei(ethers.BigNumber.from(tip))} gwei`);
} catch {
  console.log("eth_maxPriorityFeePerGas: not supported by this RPC");
}

// Timestamps of the last 20 blocks.
const blocks = [];
for (let n = latest.number - 19; n <= latest.number; n++) blocks.push(await provider.getBlock(n));
const seconds = new Set(blocks.map((b) => b.timestamp));
const spanS = blocks[blocks.length - 1].timestamp - blocks[0].timestamp;
console.log(`\nLast 20 blocks span ${spanS} s and use ${seconds.size} different timestamp seconds.`);
console.log("block      timestamp (UTC)            txs");
for (const b of blocks) {
  console.log(`${String(b.number).padEnd(10)} ${new Date(b.timestamp * 1000).toISOString()}  ${b.transactions.length}`);
}

// Your wallet.
const pkp = process.env.PKP_ADDRESS;
if (pkp && ethers.utils.isAddress(pkp)) {
  const address = ethers.utils.getAddress(pkp);
  const balance = await provider.getBalance(address);
  const nonce = await provider.getTransactionCount(address, "latest");
  const pending = await provider.getTransactionCount(address, "pending");
  console.log(`\nPKP wallet ${address}`);
  console.log(`  balance ${ethers.utils.formatEther(balance)} ETH, nonce ${nonce} (pending ${pending})`);
  console.log(`  ${net.explorer}/address/${address}`);
} else {
  console.log("\n(Set PKP_ADDRESS in .env to also see your wallet's balance.)");
}
