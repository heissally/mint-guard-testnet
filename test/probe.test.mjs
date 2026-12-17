// Tests for lit-actions/probe.js.
// They run the real action file on your computer with a fake Lit and a
// throwaway test wallet. No network, no real keys, no money.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { loadAction, makeFakeLit } from "../src/load-action.mjs";

const ACTION = fileURLToPath(new URL("../lit-actions/probe.js", import.meta.url));
const TESTNET = 46630;
const MAINNET = 4663;

// A brand-new random wallet for each test run. It never holds funds.
function setup() {
  const wallet = ethers.Wallet.createRandom();
  const { Lit, calls } = makeFakeLit(wallet);
  const main = loadAction(ACTION, Lit);
  return { wallet, calls, main };
}

function goodParams(wallet, overrides = {}) {
  return {
    pkpId: wallet.address,
    chainId: TESTNET,
    nonce: 0,
    gasLimit: "100000",
    maxFeePerGas: "20000000", // 0.02 gwei
    maxPriorityFeePerGas: "0",
    ...overrides,
  };
}

// The private key must never appear anywhere in what the action returns.
function assertNoKey(result, wallet) {
  const text = JSON.stringify(result).toLowerCase();
  assert.ok(!text.includes(wallet.privateKey.toLowerCase().slice(2)), "private key leaked!");
}

test("signs a 0 ETH send-to-self on testnet, and does not send it", async () => {
  const { wallet, main } = setup();
  const result = await main(goodParams(wallet));
  assert.equal(result.ok, true, result.reason);
  assertNoKey(result, wallet);

  const tx = ethers.utils.parseTransaction(result.signedTx);
  assert.equal(tx.from, wallet.address);
  assert.equal(tx.to, wallet.address);
  assert.equal(tx.chainId, TESTNET);
  assert.equal(tx.type, 2);
  assert.ok(tx.value.isZero());
  assert.equal(tx.data, "0x");
  assert.equal(result.txHash, tx.hash);
});

test("also signs for mainnet (4663)", async () => {
  const { wallet, main } = setup();
  const result = await main(goodParams(wallet, { chainId: MAINNET, nonce: 7 }));
  assert.equal(result.ok, true, result.reason);
  const tx = ethers.utils.parseTransaction(result.signedTx);
  assert.equal(tx.chainId, MAINNET);
  assert.equal(tx.nonce, 7);
});

// Each refusal: the action must say no, give a reason, and never ask for the key.
const refusals = [
  ["another chain (Ethereum, 1)", { chainId: 1 }, /chainId not allowed/],
  ["chain id as text", { chainId: "46630" }, /chainId not allowed/],
  ["a recipient field", { to: "0x000000000000000000000000000000000000dEaD" }, /unexpected field: to/],
  ["a value field", { value: "1" }, /unexpected field: value/],
  ["contract data", { data: "0xa9059cbb" }, /unexpected field: data/],
  ["gas limit too high", { gasLimit: "5000000" }, /gasLimit outside/],
  ["gas limit too low", { gasLimit: "20000" }, /gasLimit outside/],
  ["gas price above 1 gwei", { maxFeePerGas: "2000000000" }, /maxFeePerGas outside/],
  ["zero gas price", { maxFeePerGas: "0" }, /maxFeePerGas outside/],
  ["tip above max fee", { maxPriorityFeePerGas: "30000000" }, /maxPriorityFeePerGas/],
  ["total gas cost above cap", { gasLimit: "1000000", maxFeePerGas: "1000000000" }, /total gas cost/],
  ["gas as a JS number", { gasLimit: 100000 }, /gasLimit must be/],
  ["gas in hex", { gasLimit: "0x186a0" }, /gasLimit must be/],
  ["negative nonce", { nonce: -1 }, /nonce/],
  ["fractional nonce", { nonce: 1.5 }, /nonce/],
  ["bad pkpId", { pkpId: "not-an-address" }, /pkpId/],
];

for (const [name, overrides, reason] of refusals) {
  test(`refuses ${name}`, async () => {
    const { wallet, calls, main } = setup();
    const result = await main(goodParams(wallet, overrides));
    assert.equal(result.ok, false);
    assert.match(result.reason, reason);
    assert.equal(calls.length, 0, "the key must not be requested for a refused request");
    assertNoKey(result, wallet);
  });
}

test("refuses when js_params is missing", async () => {
  const { main } = setup();
  for (const params of [undefined, null, "hello", [1, 2]]) {
    const result = await main(params);
    assert.equal(result.ok, false);
  }
});

test("refuses a PKP that Lit will not unlock, without leaking the error", async () => {
  const { main } = setup();
  const other = ethers.Wallet.createRandom();
  const result = await main(goodParams(other));
  assert.equal(result.ok, false);
  assert.equal(result.reason, "could not load the wallet for this pkpId");
});

test("refuses if Lit returns a key for a different wallet", async () => {
  const wallet = ethers.Wallet.createRandom();
  const impostor = ethers.Wallet.createRandom();
  const Lit = { Actions: { getPrivateKey: async () => impostor.privateKey } };
  const main = loadAction(ACTION, Lit);
  const result = await main(goodParams(wallet));
  assert.equal(result.ok, false);
  assert.equal(result.reason, "the key does not match pkpId");
  assertNoKey(result, impostor);
});
