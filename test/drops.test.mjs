// Milestone 5: reading a drop, storing it, and the /adddrop, /limits and
// /confirm commands. No network: the chain is faked at the JSON-RPC level.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ethers } from "ethers";
import { createBot } from "../src/bot.mjs";
import { createDropCommands } from "../src/drop-commands.mjs";
import { DropProblem, checkTestStage, cleanName, readDrop } from "../src/drop-reader.mjs";
import { MAX_OPEN_DROPS, openDrops } from "../src/drops.mjs";
import { SEADROP_ABI, SEADROP_ADDRESS } from "../src/seadrop.mjs";

const NOW = 1_800_000_000;
const ME = "55512345";
const OTHER = "66612345";
const addr = (b) => ethers.utils.getAddress("0x" + b.repeat(20));
const DROP = addr("d4");
const user = { network: "testnet", chainId: 46630, wallet: addr("a1"), guard: addr("b2"), cid: "Qm" + "T".repeat(44), maxSpendWei: ethers.utils.parseEther("0.001").toString(), vault: addr("c3"), linkedAt: "x" };
const price = ethers.utils.parseEther("0.0001").toString();
const wlStage = (over = {}) => ({ nftContract: DROP, dropSlug: "test-drop", stageIndex: 1, priceWei: price, maxPerWallet: 2, startTime: NOW + 3600, endTime: NOW + 90000, ...over });

const nftI = new ethers.utils.Interface(["function name() view returns (string)", "function getMintStats(address) view returns (uint256,uint256,uint256)"]);
const seaI = new ethers.utils.Interface(SEADROP_ABI);
function chain(over = {}) {
  const c = { code: "0x6001", name: "Test Drop", minted: 0, supply: 2, max: 100, pub: [0, 0, 0, 0, 0, false], fail: null, calls: [], ...over };
  c.send = async (method, params) => {
    c.calls.push(method);
    if (c.fail) throw c.fail;
    if (method === "eth_getCode") return c.code;
    assert.equal(method, "eth_call", "only reads");
    const { to, data } = params[0];
    const revert = Object.assign(new Error("execution reverted"), { code: 3 });
    if (to === SEADROP_ADDRESS) return seaI.encodeFunctionResult("getPublicDrop", [c.pub]);
    if (c.notDrop) throw revert;
    if (data.startsWith(nftI.getSighash("name"))) return nftI.encodeFunctionResult("name", [c.name]);
    return nftI.encodeFunctionResult("getMintStats", [c.minted, c.supply, c.max]);
  };
  return c;
}

function world({ chainOver, stage = wlStage() } = {}) {
  const w = { chain: chain(chainOver), stage, now: NOW, drops: openDrops(":memory:"), links: [], cancelled: 0, users: { [ME]: user, [OTHER]: { ...user, wallet: addr("e5") } } };
  const dropCommand = createDropCommands({ approvals: { link: (q) => { w.links.push(q); return "http://127.0.0.1:8787/approve#CODE"; }, cancel: () => { w.cancelled++; } }, drops: w.drops, nowS: () => w.now, readDrop: (n, nftContract, wallet) => readDrop({ send: w.chain.send, nftContract, wallet, testStage: w.stage }) });
  const bot = createBot({ allowedIds: [ME, OTHER], users: w.users, readWallet: async () => { throw new Error("unused"); }, dropCommand, nowS: () => w.now });
  w.say = async (text, from = ME) => {
    const out = await bot.handle({ update_id: 1, message: { message_id: 1, date: w.now, text, from: { id: Number(from), is_bot: false }, chat: { id: Number(from), type: "private" } } });
    w.log = out.log;
    return out.replies.map((r) => r.text).join("\n");
  };
  return w;
}

test("the whole flow: add, set limits, confirm", async () => {
  const w = world();
  const added = await w.say(`/adddrop ${DROP}`);
  assert.match(added, /Drop 1: Test Drop \(Robinhood Chain testnet\)/);
  assert.ok(added.includes(DROP));
  assert.match(added, /Minted: 2 of 100\. Your wallet: 0\./);
  assert.match(added, /WL stage: 0\.0001 ETH each, max 2 per wallet, opens .* UTC \(in 1 h 0 min\)/);
  assert.equal(w.log, "answered /adddrop");
  const limits = await w.say("/limits 1 2 0.0002");
  assert.match(limits, /Mint: 2 NFT\(s\)/);
  assert.match(limits, /0\.0002 ETH each, 0\.0004 ETH in total/);
  assert.match(await w.say("/approve 1"), /Confirm your limits first/);
  assert.match(await w.say("/confirm 1"), /waiting for your wallet's approval[^]*http:\/\/127\.0\.0\.1:8787\/approve#CODE/);
  const d = w.drops.get(ME, 1);
  assert.equal(d.status, "awaiting_approval");
  assert.deepEqual([d.quantity, d.approvalQuantity, d.maxPriceWei, d.wallet, d.guard, d.dropSlug], [2, 2, ethers.utils.parseEther("0.0002").toString(), user.wallet, user.guard, "test-drop"]);
  const { id, ...signed } = w.links[0].approval;
  assert.match(id, /^[0-9]+$/);
  assert.deepEqual(signed, { guard: user.guard, nftContract: DROP, dropSlug: "test-drop", quantity: "2", maxPricePerNftWei: d.maxPriceWei, notBefore: String(NOW + 3600), notAfter: String(NOW + 90000) });
  assert.deepEqual([w.links[0].telegramId, w.links[0].dropId, w.links[0].wallet, w.links[0].chainId, w.links[0].quantity], [ME, 1, user.wallet, 46630, 2]);
  assert.match(await w.say("/approve 1"), /approve#CODE/);
  assert.notEqual(w.links[1].approval.id, id, "a new link is a new approval");
  // New limits cancel the old link and need confirming again.
  const before = w.cancelled;
  assert.match(await w.say("/limits 1 1 0.0001"), /Mint: 1 NFT/);
  assert.equal(w.cancelled, before + 1);
  assert.equal(w.drops.get(ME, 1).status, "limits");
  assert.match(await w.say("/confirm 1"), /approve#CODE/);
  assert.equal(w.drops.approve(ME, 1, w.links[2].approval, "0xab"), true);
  for (const t of ["/limits 1 1 0.0001", "/confirm 1", "/approve 1"]) assert.match(await w.say(t), /already approved/);
});

test("the approval quantity counts what the wallet already minted", async () => {
  const w = world({ chainOver: { minted: 1 } });
  await w.say(`/adddrop ${DROP}`);
  assert.match(await w.say("/limits 1 2 0.0001"), /at most 1\.\nNothing was changed/);
  assert.match(await w.say("/limits 1 1 0.0001"), /Mint: 1 NFT/);
  assert.equal(w.drops.get(ME, 1).approvalQuantity, 2);
});

test("limits that can't work are refused and nothing is saved", async () => {
  const w = world({ stage: wlStage({ maxPerWallet: 50 }) });
  await w.say(`/adddrop ${DROP}`);
  for (const [text, want] of [
    ["/limits 1 2 0.0006", /up to 0\.0012 ETH, above your guard's spending ceiling of 0\.001 ETH/],
    ["/limits 1 1 0.00009", /above your maximum/],
    ["/limits 1 51 0.0001", /at most 50/],
    ["/limits 1 101 0.0001", /at most 100 at once/],
    ["/limits 1 0 0.0001", /Send the drop number/],
    ["/limits 1 1 -1", /Send the drop number/],
    ["/limits 1 1 1e3", /Send the drop number/],
    ["/limits 1 1.5 0.1", /Send the drop number/],
    ["/limits 1", /Send the drop number/],
    ["/limits 9 1 0.0001", /no drop 9/],
    ["/confirm 1", /Set your limits first/],
    ["/approve 1", /Set your limits first/],
    ["/approve", /\/approve 1/],
    ["/confirm 1 2", /Send the drop number/],
  ]) assert.match(await w.say(text), want, text);
  assert.equal(w.drops.get(ME, 1).status, "draft");
  assert.match(await w.say("/limits 1 10 0.0001"), /0\.001 ETH in total/, "exactly the ceiling is allowed");
  w.chain.supply = 95;
  assert.match(await w.say("/limits 1 6 0.0001"), /Only 5 NFT/);
  w.chain.supply = 100;
  assert.match(await w.say("/limits 1 1 0.0001"), /sold out/);
});

test("confirm refuses if the price, time or your minted count changed", async () => {
  for (const change of [(w) => { w.stage = wlStage({ priceWei: "200000000000000" }); }, (w) => { w.stage = wlStage({ startTime: NOW + 60 }); }, (w) => { w.chain.minted = 1; }]) {
    const w = world();
    await w.say(`/adddrop ${DROP}`);
    await w.say("/limits 1 1 0.0005");
    change(w);
    assert.match(await w.say("/confirm 1"), /changed since you set your limits/);
    assert.equal(w.drops.get(ME, 1).status, "limits");
  }
});

test("nobody reaches another user's drop, or one added for another wallet or guard", async () => {
  const w = world();
  await w.say(`/adddrop ${DROP}`);
  await w.say("/limits 1 1 0.0001");
  assert.match(await w.say("/limits 1 2 0.0001", OTHER), /no drop 1/);
  assert.match(await w.say("/confirm 1", OTHER), /no drop 1/);
  assert.match(await w.say("/approve 1", OTHER), /no drop 1/);
  assert.deepEqual(w.links, []);
  assert.equal(w.drops.confirm(OTHER, 1), false);
  assert.equal(w.drops.get(ME, 1).status, "limits");
  w.users[ME] = { ...user, guard: addr("f6") };
  assert.match(await w.say("/confirm 1"), /different wallet or guard/);
});

test("/drops lists what each drop needs, newest first, and /cancel removes one", async () => {
  const w = world();
  assert.match(await w.say("/drops"), /no drops/);
  for (let i = 0; i < 4; i++) await w.say(`/adddrop ${DROP}`);
  for (const i of [2, 3, 4]) await w.say(`/limits ${i} 1 0.0002`);
  for (const i of [3, 4]) await w.say(`/confirm ${i}`);
  assert.equal(w.drops.approve(ME, 4, w.links[1].approval, "0xab"), true);
  const t = await w.say("/drops");
  assert.match(t, /^4\. Test Drop[^]*1 NFT\(s\), max 0\.0002 ETH each; opens [^]*APPROVED[^]*3\. [^]*\/approve 3[^]*2\. [^]*\/confirm 2[^]*1\. [^]*\/limits 1[^]*\/cancel <number>$/);
  assert.equal(w.log, "answered /drops");
  assert.match(await w.say("/drops", OTHER), /no drops/);
  assert.match(await w.say("/cancel 4", OTHER), /no drop 4/);
  const before = w.cancelled;
  const c = await w.say("/cancel 4");
  assert.match(c, /Drop 4 \(Test Drop\) is cancelled\. I erased your wallet's approval/);
  assert.equal(w.cancelled, before + 1, "an open approval page is closed");
  const d = w.drops.get(ME, 4);
  assert.deepEqual([d.status, d.approval, d.signature], ["cancelled", null, null]);
  assert.match(await w.say("/cancel 4"), /already cancelled/);
  for (const x of ["/limits 4 1 0.0001", "/confirm 4", "/approve 4"]) assert.match(await w.say(x), /was cancelled/);
  assert.equal(w.drops.approve(ME, 4, w.links[1].approval, "0xab"), false, "a late signature can't revive it");
  // Cancelled while its approval page is open.
  await w.say("/cancel 3");
  assert.equal(w.drops.approve(ME, 3, w.links[0].approval, "0xab"), false);
  assert.ok(!(await w.say("/drops")).includes("3. Test"));
  for (const bad of ["/cancel", "/cancel x", "/cancel 1 2", "/cancel 0"]) assert.match(await w.say(bad), /Send the drop number/);
  w.now = NOW + 90001;
  assert.match(await w.say("/drops"), /stage ended\nnot approved/);
  // A drop from before the wallet changed is marked, and can still be cancelled.
  w.users[ME] = { ...user, guard: addr("f6") };
  assert.match(await w.say("/drops"), /added for another wallet or guard/);
  assert.match(await w.say("/cancel 1"), /is cancelled\./);
});

test("the longest possible /drops list fits in one Telegram message", async () => {
  const w = world({ chainOver: { name: "\u{1F680}".repeat(60) }, stage: wlStage({ maxPerWallet: 100, priceWei: "1" }) });
  for (let i = 1; i <= MAX_OPEN_DROPS; i++) { await w.say(`/adddrop ${DROP}`); await w.say(`/limits ${i} 100 0.000000000000000001`); await w.say(`/confirm ${i}`); }
  const t = await w.say("/drops");
  assert.match(t, /^20\. /);
  assert.ok(t.length <= 4096, `${t.length} characters`);
});

test("adddrop: bad input, not a drop, no stages, all ended, too many", async () => {
  const w = world();
  assert.match(await w.say("/adddrop"), /contract address/);
  assert.match(await w.say("/adddrop https://opensea.io/collection/x"), /links come with mainnet/);
  assert.match(await w.say("/adddrop 0x1234"), /contract address/);
  const typo = DROP.replace(/[a-zA-Z](?=[^a-zA-Z]*$)/, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
  assert.match(await w.say(`/adddrop ${typo}`), /typo/);
  w.chain.code = "0x";
  assert.match(await w.say(`/adddrop ${DROP}`), /no contract/);
  w.chain.code = "0x6001"; w.chain.notDrop = true;
  assert.match(await w.say(`/adddrop ${DROP}`), /isn't an OpenSea SeaDrop drop/);
  w.chain.notDrop = false; w.stage = null;
  assert.match(await w.say(`/adddrop ${DROP}`), /found no stage/);
  w.stage = wlStage({ startTime: NOW - 100, endTime: NOW - 1 });
  assert.match(await w.say(`/adddrop ${DROP}`), /Every stage has ended/);
  assert.equal(w.drops.countOpen(ME), 0, "nothing was saved");
  w.stage = wlStage();
  for (let i = 0; i < MAX_OPEN_DROPS; i++) await w.say(`/adddrop ${DROP}`);
  assert.match(await w.say(`/adddrop ${DROP}`), /already have 20 drops/);
});

test("a network fault is never reported as 'not a drop', and shows no details", async () => {
  const w = world({ chainOver: { fail: Object.assign(new Error("bad response https://rpc.example/KEY"), { code: "SERVER_ERROR" }) } });
  const t = await w.say(`/adddrop ${DROP}`);
  assert.match(t, /Couldn't read the drop from Robinhood Chain testnet/);
  assert.ok(!t.includes("rpc.example"));
});

test("readDrop: the public stage comes from the chain; the test stage only for its own contract", async () => {
  const c = chain({ pub: [5, NOW + 10, NOW + 20, 3, 1000, true] });
  const d = await readDrop({ send: c.send, nftContract: DROP, wallet: user.wallet, testStage: wlStage({ nftContract: addr("99") }) });
  assert.deepEqual(d.stages, [{ kind: "public", index: 0, priceWei: "5", startTime: NOW + 10, endTime: NOW + 20, maxPerWallet: 3 }]);
  await assert.rejects(readDrop({ send: chain({ code: "0x" }).send, nftContract: DROP, wallet: user.wallet }), DropProblem);
});

test("names from contracts are cleaned; a malformed test stage is refused", () => {
  assert.equal(cleanName("Good\n\nDrop 1: ‮evil​"), "GoodDrop 1: evil");
  assert.equal(Array.from(cleanName("x".repeat(5000))).length, 60);
  assert.equal(cleanName("\n"), "(no name)");
  for (const bad of [null, {}, wlStage({ endTime: 5 }), wlStage({ priceWei: "-1" }), wlStage({ stageIndex: 0 }), wlStage({ dropSlug: "Bad Slug" })]) assert.throws(() => checkTestStage(bad), /malformed/);
});

test("the database file is private and keeps its drops", () => {
  const path = join(mkdtempSync(join(tmpdir(), "drops-")), "data", "drops.db");
  const a = openDrops(path);
  a.add(ME, user, { nftContract: DROP, dropSlug: "x", name: "n'); DROP TABLE drops;--", stages: [] }, NOW);
  a.close();
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const b = openDrops(path);
  assert.equal(b.get(ME, 1).name, "n'); DROP TABLE drops;--");
  b.close();
});
