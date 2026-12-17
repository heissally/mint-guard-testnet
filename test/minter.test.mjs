// Milestone 6: minting an approved drop by itself. Everything outside is
// faked (chain, Lit, Telegram), with a virtual clock.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import { openDrops } from "../src/drops.mjs";
import { LEAD_S, REMIND_S, createMinter, scrub } from "../src/minter.mjs";
import { createDropCommands } from "../src/drop-commands.mjs";

const T = 1_800_000_000; // the opening
const ME = "55512345";
const addr = (b) => ethers.utils.getAddress("0x" + b.repeat(20));
const HASH = "0x" + "ab".repeat(32);
const user = { network: "testnet", chainId: 46630, wallet: addr("a1"), guard: addr("b2"), maxSpendWei: "1000000000000000" };
const stage = (over = {}) => ({ kind: "signed", index: 1, priceWei: "100000000000000", startTime: T, endTime: T + 86400, maxPerWallet: 2, ...over });
const sent = { ok: true, txHash: HASH, sends: [{ where: "sequencer", atRealMs: T * 1000 + 80, accepted: true }, { where: "rpc", atRealMs: T * 1000 + 81, accepted: true }], timings: { realTimeSynced: true, realTimePlusMinusMs: 6, keyOpenMs: 55, mintTxReadyAtRealMs: T * 1000 + 55, checkedAtRealMs: T * 1000 + 60, signedAtRealMs: T * 1000 + 70 } };

function world(over = {}) {
  const w = { now: T - 3600, runs: [], said: [], logs: [], drops: over.drops || openDrops(":memory:"), users: { [ME]: { ...user } }, minted: 0, supply: "2", stages: [stage()], balance: ethers.utils.parseEther("0.002"), nonce: 0, pending: 0, chainDown: false, answer: async () => { w.minted++; return sent; }, rec: { status: 1, tokenIds: ["3"], paidWei: "100000000000000", gasWei: "3000000000000", block: 9, timestamp: T, position: 1 }, ...over };
  const down = () => { if (w.chainDown) throw new Error("SECRET-URL https://rpc/KEY"); };
  w.readDrop = async () => { down(); return { minted: w.minted, supply: w.supply, maxSupply: "100", stages: w.stages }; };
  w.make = () => createMinter({
    drops: w.drops, users: w.users, readDrop: w.readDrop, nowMs: () => w.now * 1000, sleep: async (ms) => { w.now += ms / 1000; },
    readChain: async () => { down(); return { balance: w.balance, nonce: w.nonce, pending: w.pending, baseFee: ethers.BigNumber.from("10000000"), block: 5 }; },
    getMintTx: async () => { if (w.noTx) throw new Error("x"); return { to: "x" }; },
    runGuard: async (d) => { w.runs.push(d.id); return w.answer(d); },
    receipt: async () => { down(); return w.rec; }, findMint: async () => (w.lostTx ? null : HASH), landing: async () => ({ blocksBefore: 1, position: 1 }),
    notify: async (id, text) => { w.said.push([id, text]); }, log: (t) => w.logs.push(t),
  });
  w.m = w.make();
  w.add = (o = {}) => {
    const d = w.drops.add(ME, user, { nftContract: addr("d4"), dropSlug: "t", name: "Test", stages: [stage(o)] }, w.now);
    w.drops.setLimits(ME, d.id, { stage: stage(o), quantity: 1, approvalQuantity: 1, maxPriceWei: "100000000000000" });
    w.drops.confirm(ME, d.id);
    const s = stage(o);
    assert.ok(w.drops.approve(ME, d.id, { guard: user.guard, nftContract: addr("d4"), dropSlug: "t", quantity: "1", maxPricePerNftWei: "100000000000000", notBefore: String(s.startTime), notAfter: String(s.endTime), id: "7" }, "0x51"));
    return d.id;
  };
  w.at = async (t) => { w.now = t; w.m.tick(); await w.m.idle(); };
  w.last = () => w.said.at(-1)[1];
  w.state = (id) => w.drops.get(ME, id).mint?.state ?? null;
  w.cmd = (c, ...args) => createDropCommands({ drops: w.drops, readDrop: w.readDrop, approvals: { cancel() {}, link() {} }, nowS: () => w.now, mintNow: w.m.mintNow })(c, args, ME, w.users[ME]);
  return w;
}

test("reminds once, starts one run before the opening, reports it, and never runs again", async () => {
  const w = world();
  const id = w.add();
  await w.at(T - REMIND_S - 1);
  assert.equal(w.said.length, 0);
  await w.at(T - REMIND_S);
  assert.match(w.last(), /Reminder: Drop 1 \(Test\) opens in 15 min[^]*0\.002 ETH, which is enough[^]*mint 1 NFT\(s\) by myself/);
  await w.at(T - REMIND_S + 1);
  await w.at(T - LEAD_S - 1);
  assert.equal(w.said.length, 1, "one reminder");
  assert.equal(w.runs.length, 0);
  await w.at(T - LEAD_S);
  assert.deepEqual(w.runs, [id]);
  assert.match(w.said[1][1], /Starting the guard[^]*opens in 50 s and can't be cancelled/);
  assert.match(w.last(), /^MINTED: Drop 1[^]*1 NFT\(s\) in your WL wallet: #3\nPaid: 0\.0001 ETH, plus 0\.000003 ETH gas\nSpeed: sent 0\.080 s after the opening, landed in the opening second\.[^]*\/tx\/0xabab/);
  const m = w.drops.get(ME, id).mint;
  assert.deepEqual([m.state, m.timings.sentMs, m.timings.readyMs, m.blocksBefore], ["minted", 80, 55, 1]);
  assert.equal(w.drops.get(ME, id).signature, null, "the used approval's signature is erased");
  for (const t of [T - 10, T, T + 5, T + 90000]) await w.at(t);
  assert.equal(w.runs.length, 1);
  assert.equal(w.said.length, 3);
  assert.match(await w.cmd("mint", "1"), /is finished/);
  assert.match(await w.cmd("cancel", "1"), /is finished/);
  assert.match(await w.cmd("limits", "1", "1", "0.0001"), /is finished/);
  assert.match(await w.cmd("drops"), /Finished:\n1\. Test: MINTED 1 NFT/);
});

test("/cancel works until the run starts, and not after", async () => {
  const w = world();
  w.add(); const second = w.add({ startTime: T + 5000 });
  assert.match(await w.cmd("cancel", "1"), /is cancelled/);
  await w.at(T - 10);
  assert.equal(w.runs.length, 0);
  let during;
  w.answer = async () => { during = [await w.cmd("cancel", String(second)), await w.cmd("drops"), await w.cmd("mint", String(second))]; return sent; };
  w.stages = [stage({ startTime: T + 5000 })];
  await w.at(T + 5000 - 20);
  assert.match(during[0], /being minted right now, so it can't be cancelled/);
  assert.match(during[1], /MINTING now/);
  assert.match(during[2], /is finished|being minted/);
  assert.equal(w.state(second), "minted");
});

test("never mints late by itself: it asks once, and only /mint starts it", async () => {
  const w = world();
  w.add();
  assert.match(await w.cmd("mint", "1"), /isn't open yet/);
  await w.at(T);
  await w.at(T + 1);
  await w.at(T + 500);
  assert.equal(w.runs.length, 0);
  assert.equal(w.said.length, 1);
  assert.match(w.last(), /already open[^]*won't mint it by myself[^]*\/mint 1/);
  assert.match(await w.cmd("drops"), /not started: \/mint 1/);
  assert.match(await w.cmd("mint", "1"), /OK, minting drop 1 now/);
  assert.match(await w.cmd("mint", "1"), /is finished|right now/, "a second /mint can't start another");
  await w.m.idle();
  assert.equal(w.runs.length, 1);
  assert.match(w.last(), /^MINTED/);
  assert.doesNotMatch(w.last(), /Speed/);
});

test("a stage that ended is reported once as missed", async () => {
  const w = world();
  w.add();
  await w.at(T + 86401);
  await w.at(T + 86402);
  assert.equal(w.runs.length, 0);
  assert.equal(w.said.length, 1);
  assert.match(w.last(), /wasn't minted\. Nothing was sent/);
  assert.equal(w.state(1), "missed");
});

test("known problems stop it before Lit is used: changed, sold out, too little ETH, pending, minted elsewhere", async () => {
  for (const [change, want] of [
    [(w) => { w.stages = [stage({ priceWei: "5" })]; }, /changed after you approved/],
    [(w) => { w.stages = [stage({ startTime: T + 60 })]; }, /changed after you approved/],
    [(w) => { w.supply = "100"; }, /sold out/],
    [(w) => { w.balance = ethers.utils.parseEther("0.000105"); }, /has 0\.000105 ETH and needs about 0\.000109 ETH/],
    [(w) => { w.pending = 1; }, /another transaction pending/],
    [(w) => { w.minted = 1; }, /minted from this drop after you approved/],
  ]) {
    const w = world();
    w.add();
    change(w);
    await w.at(T - 600);
    assert.match(w.last(), want);
    assert.match(w.last(), /^Reminder[^]*Problem:/);
    await w.at(T - 40);
    assert.equal(w.runs.length, 0, "no Lit run");
    assert.match(w.last(), /^NOT MINTED/);
    assert.match(w.last(), want);
    assert.match(w.last(), /nothing was spent/);
    assert.equal(w.said.length, 2, "no 'starting' message for a run that never starts");
    await w.at(T - 30);
    assert.equal(w.state(1), "failed");
  }
});

test("a guard refusal, a Lit refusal, no mint data: not minted, not retried", async () => {
  for (const [over, want] of [
    [{ answer: async () => ({ ok: false, reason: "the price is above the approved maximum" }) }, /The guard refused: the price is above the approved maximum\./],
    [{ answer: async () => { throw Object.assign(new Error("Lit returned HTTP 402 KEY"), { status: 402 }); } }, /Lit refused to run the guard \(HTTP 402\)/],
    [{ noTx: true }, /couldn't get the mint data/],
  ]) {
    const w = world(over);
    w.add();
    for (const t of [T - 40, T - 20, T - 1, T + 50]) await w.at(t);
    assert.ok(w.runs.length <= 1);
    assert.match(w.last(), want);
    assert.equal(w.said.filter(([, t]) => /^NOT MINTED/.test(t)).length, 1);
    assert.doesNotMatch(w.last(), /KEY/);
  }
});

test("a mint that reverts on chain says only gas was spent", async () => {
  const w = world();
  w.rec = { ...w.rec, status: 0, tokenIds: [] };
  w.add();
  await w.at(T - 40);
  assert.match(w.last(), /NOT MINTED[^]*failed on chain[^]*sold out[^]*only gas: 0\.000003 ETH/);
  const x = world();
  x.rec = { ...x.rec, status: 0, tokenIds: [], timestamp: T - 1 };
  x.add();
  await x.at(T - 40);
  assert.match(x.last(), /landed just before the opening second/);
});

test("the answer is lost: the chain decides, and it waits until a lost run can't mint any more", async () => {
  // It did mint.
  let w = world({ answer: async () => { w.minted = 1; throw new Error("socket hang up"); } });
  w.add();
  await w.at(T - 40);
  assert.match(w.last(), /^MINTED[^]*#3/);
  // It minted, but the transaction can't be found.
  w = world({ lostTx: true, answer: async () => { w.minted = 1; return null; } });
  w.add();
  await w.at(T - 40);
  assert.match(w.last(), /^MINTED[^]*the chain shows your wallet has the NFT/);
  // It didn't.
  w = world({ answer: async () => { throw new Error("socket hang up"); } });
  w.add();
  await w.at(T - 40);
  assert.ok(w.now > T + 60, "not before the stage had been open for a minute");
  assert.match(w.last(), /^NOT MINTED[^]*the chain shows nothing was minted/);
  // The chain can't be reached either.
  w = world({ answer: async () => { w.chainDown = true; throw Object.assign(new Error("x"), { status: 500 }); } });
  w.add();
  await w.at(T - 40);
  assert.match(w.last(), /^UNCLEAR[^]*Look at your wallet/);
  assert.equal(w.state(1), "unclear");
  assert.equal(w.runs.length, 1);
});

test("a restart in the middle of a run looks up the result and never starts a second", async () => {
  for (const didMint of [true, false]) {
    const w = world();
    w.add();
    w.now = T - 40;
    assert.equal(w.drops.startMint(1, w.now), true); // the old process claimed it, then died
    w.minted = didMint ? 1 : 0;
    w.m = w.make();
    w.m.recover();
    w.m.tick();
    await w.m.idle();
    assert.equal(w.runs.length, 0);
    assert.equal(w.state(1), didMint ? "minted" : "failed");
  }
});

test("the claim works once, and one wallet runs one mint at a time", async () => {
  const w = world();
  w.add(); w.add();
  assert.deepEqual([w.drops.startMint(1, 1), w.drops.startMint(1, 1), w.drops.startMint(2, 1)], [true, false, false]);
  w.drops.endMint(1, "failed", {});
  assert.equal(w.drops.endMint(1, "minted", {}), false, "a result is final");
  assert.deepEqual([w.drops.startMint(1, 1), w.drops.startMint(2, 1)], [false, true]);
  // Two bots on one database: one run.
  const x = world();
  x.add();
  const other = x.make();
  x.now = T - 40;
  x.m.tick(); other.tick();
  await Promise.all([x.m.idle(), other.idle()]);
  assert.equal(x.runs.length, 1);
});

test("a drop for another wallet or guard is never minted", async () => {
  const w = world();
  w.add();
  w.users[ME].guard = addr("f6");
  for (const t of [T - 600, T - 40, T + 1]) await w.at(t);
  assert.deepEqual([w.runs.length, w.said.length], [0, 0]);
});

test("if the chain can't be read beforehand, the guard still runs (it checks everything itself)", async () => {
  const w = world({ chainDown: true });
  w.answer = async () => { w.chainDown = false; return sent; };
  w.add();
  await w.at(T - 600);
  assert.match(w.last(), /couldn't check the drop just now/);
  await w.at(T - 40);
  assert.match(w.last(), /^MINTED/);
});

test("no secret reaches a message or a log line", async () => {
  const blob = "QUJD".repeat(150), key = "0x" + "7f".repeat(32);
  assert.equal(scrub(`x ${key} ${blob} bot 1234567890:AAH${"a".repeat(40)} id ${ME}`).replace(/\[removed\]/g, "*"), "x * * bot *:* id *");
  const w = world({ answer: async () => ({ ok: false, reason: `bad ${blob} ${key} ${ME}` }) });
  w.add();
  await w.at(T - 600);
  await w.at(T - 40);
  w.drops.endMint = () => { throw new Error(key); };
  w.add();
  await w.at(T - 30);
  const all = [...w.said.map(([, t]) => t), ...w.logs].join("\n");
  for (const s of [blob, key, ME, "SECRET", "0x51"]) assert.ok(!all.includes(s), s.slice(0, 12));
  for (const l of w.logs) assert.doesNotMatch(l, /\d/, "log lines are fixed sentences");
});
