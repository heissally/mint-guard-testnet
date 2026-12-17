// Step 4c: ask the guard itself (inside Lit) for its wallet address.
//
// Usage: npm run guard:address                     (testnet, for the test owner)
//        npm run guard:address -- --network mainnet --owner 0x...
//
// Runs the guard's "address" operation. It needs no approval and moves
// nothing: the guard only reports its own address, owner and chain. We get
// the address straight from Lit, never from anywhere else (Lit's advice).
// Costs about $0.01 of Lit credit.

import { ethers } from "ethers";
import { runLitAction } from "../src/lit.mjs";
import { loadGuard, updateGuardInfo } from "../src/guard-files.mjs";
import { NETWORKS, connect } from "../src/chains.mjs";
import { guardTarget } from "./guard-owner.mjs";

const { network, owner } = guardTarget(process.argv.slice(2));
const { code, info } = loadGuard(network, owner);

console.log(`Asking the ${network} guard (CID ${info.cid}) for its address...`);
const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: { op: "address" } });
const res = r.response && typeof r.response === "object" ? r.response : null;
if (r.hasError || !res) throw new Error(`Lit reported an error or an unexpected answer. Logs: ${r.logs}`);
if (!res.ok) throw new Error(`The guard refused: ${res.reason}`);
if (res.owner !== owner || res.chainId !== info.chainId) {
  throw new Error(`The guard reports owner ${res.owner} on chain ${res.chainId}, expected ${owner} on ${info.chainId}. Stopping.`);
}
if (!ethers.utils.isAddress(res.guard)) throw new Error("The guard's answer has no valid address.");
if (info.guard && info.guard !== res.guard) {
  throw new Error(`The guard now reports ${res.guard}, but earlier it reported ${info.guard}. Stopping: paste this back.`);
}
updateGuardInfo(network, owner, { guard: res.guard });

const net = { ...NETWORKS[network], rpcUrl: process.env[NETWORKS[network].rpcEnv] || NETWORKS[network].defaultRpc };
const provider = await connect(net);
const [balance, nonce] = await Promise.all([provider.getBalance(res.guard), provider.getTransactionCount(res.guard)]);

console.log(`Lit run took ${r.ms} ms (${res.version}).`);
console.log(`\nGuard wallet: ${res.guard}`);
console.log(`Owner:        ${res.owner}`);
console.log(`Chain:        ${net.name} (chain ID ${res.chainId})`);
console.log(`Balance:      ${ethers.utils.formatEther(balance)} ETH, nonce ${nonce}`);
console.log(`Explorer:     ${net.explorer}/address/${res.guard}`);
console.log("\nSaved the address next to the guard's code (guards/, not committed).");
