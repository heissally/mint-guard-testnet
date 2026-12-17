// Robinhood Chain settings and small helpers shared by the scripts.
// Chain IDs here must match CONFIG.ALLOWED_CHAIN_IDS in lit-actions/probe.js.

import { ethers } from "ethers";

export const NETWORKS = {
  testnet: {
    key: "testnet",
    name: "Robinhood Chain testnet",
    chainId: 46630,
    defaultRpc: "https://rpc.testnet.chain.robinhood.com",
    rpcEnv: "RPC_URL_TESTNET",
    explorer: "https://explorer.testnet.chain.robinhood.com",
  },
  mainnet: {
    key: "mainnet",
    name: "Robinhood Chain mainnet",
    chainId: 4663,
    defaultRpc: "https://rpc.mainnet.chain.robinhood.com",
    rpcEnv: "RPC_URL_MAINNET",
    explorer: "https://robinhoodchain.blockscout.com",
  },
};

// Reads "--network testnet" or "--network mainnet" from the command line.
// Defaults to testnet, so mainnet is never used by accident.
export function getNetwork(argv) {
  let key = "testnet";
  const i = argv.indexOf("--network");
  if (i !== -1) key = argv[i + 1];
  const eq = argv.find((a) => a.startsWith("--network="));
  if (eq) key = eq.split("=")[1];
  const net = NETWORKS[key];
  if (!net) throw new Error(`Unknown network "${key}". Use --network testnet or --network mainnet.`);
  const rpcUrl = process.env[net.rpcEnv] || net.defaultRpc;
  return { ...net, rpcUrl };
}

// Connects to the RPC and refuses to continue if it is a different chain.
export async function connect(net) {
  // The name must not be one ethers already knows: in ethers 5, "mainnet"
  // means Ethereum (chain 1) and "testnet" means Ropsten (chain 3).
  const provider = new ethers.providers.StaticJsonRpcProvider(net.rpcUrl, {
    chainId: net.chainId,
    name: `robinhood-${net.key}`,
  });
  let reported;
  try {
    reported = Number(await provider.send("eth_chainId", []));
  } catch (err) {
    throw new Error(`Could not reach the RPC at ${net.rpcUrl}: ${err.message}`);
  }
  if (reported !== net.chainId) {
    throw new Error(`The RPC at ${net.rpcUrl} is chain ${reported}, expected ${net.chainId}. Stopping.`);
  }
  return provider;
}

// Reads PKP_ADDRESS from .env and checks it looks like a wallet address.
export function requirePkpAddress() {
  const raw = process.env.PKP_ADDRESS;
  if (!raw || !ethers.utils.isAddress(raw)) {
    throw new Error("PKP_ADDRESS in .env is missing or is not a 0x wallet address.");
  }
  return ethers.utils.getAddress(raw);
}

// Shows a wei amount in gwei, for humans.
export function gwei(value) {
  return ethers.utils.formatUnits(value, "gwei");
}
