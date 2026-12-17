// Setting up a v2 guard for a wallet whose key we never have.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import { guardOwner } from "../src/guard-v2-files.mjs";
import { openWrappedKeyAddress, readInnerBlobText, wrapKeyForGuard } from "../src/keywrap.mjs";

test("--owner takes an address only, and never falls back to the test owner by mistake", () => {
  const w = ethers.Wallet.createRandom(), t = ethers.Wallet.createRandom(), env = { TESTNET_OWNER_KEY: t.privateKey };
  for (const a of [w.address, w.address.toLowerCase()]) assert.deepEqual(guardOwner(["--ceiling", "0.001", "--owner", a], env), { owner: w.address, isTestOwner: false, flag: ` --owner ${w.address}` });
  assert.deepEqual(guardOwner([], env), { owner: t.address, isTestOwner: true, flag: "" });
  assert.throws(() => guardOwner([], {}), /--owner/);
  // The last one is SeaDrop's address with one letter in the wrong case.
  for (const bad of [undefined, "", "0x1234", w.address.slice(2), "0x00005eA00Ac477B1030CE78506496e8C2dE24bf5"]) assert.throws(() => guardOwner(["--owner", bad].filter((x) => x !== undefined), env), /--owner needs/);
  for (const key of [w.privateKey, w.privateKey.slice(2)]) assert.throws(() => guardOwner(["--owner", key], env), (e) => /private key/.test(e.message) && !e.message.includes(key));
});

test("the encrypted text is accepted whole, and a key or a partial copy is refused without being repeated", async () => {
  const w = ethers.Wallet.createRandom(), guard = ethers.Wallet.createRandom();
  const blob = await wrapKeyForGuard({ privateKey: w.privateKey, guardPublicKey: guard.publicKey, chainId: 46630, owner: w.address });
  const text = JSON.stringify(blob);
  assert.equal(await openWrappedKeyAddress({ guardPrivateKey: guard.privateKey, blob: readInnerBlobText(text), chainId: 46630, owner: w.address }), w.address);
  assert.throws(() => readInnerBlobText(w.privateKey), (e) => /private key/.test(e.message) && !e.message.includes(w.privateKey));
  for (const bad of ["", "null", "[]", text.slice(0, -1), text + text, JSON.stringify({ ...blob, v: 2 }), JSON.stringify({ ...blob, key: "x" }), JSON.stringify({ ...blob, ct: blob.ct.slice(0, -2) })]) assert.throws(() => readInnerBlobText(bad), /whole encrypted text/);
});
