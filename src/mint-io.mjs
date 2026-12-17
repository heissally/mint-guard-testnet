// The minter's contact with the outside world (src/minter.mjs): chain reads,
// the testnet stand-in for OpenSea, and the guard run in Lit.

import { ethers } from "ethers";
import { loadTestStage } from "./drop-reader.mjs";
import { loadGuardV2 } from "./guard-v2-files.mjs";
import { runLitAction } from "./lit.mjs";
import { LIT_TIMEOUT_MS } from "./minter.mjs";
import { SEADROP_ADDRESS, seadropInterface } from "./seadrop.mjs";
import { presignedMintTx } from "./testdrop.mjs";

const TRANSFER = ethers.utils.id("Transfer(address,address,uint256)");
const ZERO = ethers.constants.HashZero;

export function createMintIo({ provider, litUsageKey }) {
  return {
    async readChain(network, wallet) {
      const p = await provider(network);
      const [balance, nonce, pending, block] = await Promise.all([p.getBalance(wallet), p.getTransactionCount(wallet, "latest"), p.getTransactionCount(wallet, "pending"), p.getBlock("latest")]);
      return { balance, nonce, pending, baseFee: block.baseFeePerGas, block: block.number };
    },

    // TESTNET ONLY, in OpenSea's place: the stage file already holds mint
    // signatures, made on your computer by `npm run testdrop:stage`.
    getMintTx: async (d) => presignedMintTx(loadTestStage(), d),

    // LIT: the only Lit call the bot makes. The key blob goes from its file to
    // Lit and nowhere else; only Lit can open it.
    async runGuard(d, mintTx) {
      const { code, info } = loadGuardV2("testnet", d.wallet);
      if (info.guard !== d.guard || !info.wrapped) throw Object.assign(new Error("no guard"), { status: 400 });
      const r = await runLitAction({ usageKey: litUsageKey, code, jsParams: { op: "mint", approval: d.approval, signature: d.signature, quantity: d.quantity, wrapped: info.wrapped, mintTx }, timeoutMs: LIT_TIMEOUT_MS });
      return r.hasError ? null : r.response;
    },

    async receipt(network, txHash) {
      const p = await provider(network);
      const r = await p.waitForTransaction(txHash, 1, 60_000);
      if (!r) return null;
      const [tx, block] = await Promise.all([p.getTransaction(txHash), p.getBlock(r.blockNumber)]);
      const tokenIds = r.logs.filter((l) => l.topics[0] === TRANSFER && l.topics.length === 4 && l.topics[1] === ZERO && ethers.utils.getAddress(`0x${l.topics[2].slice(26)}`) === tx.from).map((l) => ethers.BigNumber.from(l.topics[3]).toString());
      return { status: r.status, tokenIds, paidWei: tx.value.toString(), gasWei: r.gasUsed.mul(r.effectiveGasPrice).toString(), block: r.blockNumber, timestamp: block.timestamp, position: r.transactionIndex };
    },

    // Finds the wallet's mint from this drop since the run started.
    async findMint(network, d) {
      if (!d.mint || !d.mint.fromBlock) return null;
      const p = await provider(network);
      const pad = (a) => ethers.utils.hexZeroPad(a, 32);
      const logs = await p.getLogs({ address: SEADROP_ADDRESS, fromBlock: d.mint.fromBlock, toBlock: "latest", topics: [seadropInterface.getEventTopic("SeaDropMint"), pad(d.nftContract), pad(d.wallet)] });
      return logs.length ? logs[logs.length - 1].transactionHash : null;
    },

    // How many blocks of that same second came before ours (counts up to 30).
    async landing(network, r) {
      const p = await provider(network);
      let blocksBefore = 0;
      while (blocksBefore < 30 && (await p.getBlock(r.block - 1 - blocksBefore)).timestamp === r.timestamp) blocksBefore++;
      return { blocksBefore, position: r.position };
    },
  };
}
