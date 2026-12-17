// Milestone 5, step 4: the approval page, its local server, and that what the
// wallet signs is exactly what the v2 guard accepts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ethers } from "ethers";
import { APPROVAL_PAGE, CODE_TTL_MS, approvalTypedData, createApprovalServer, pageHeaders } from "../src/approval-server.mjs";
import { guardSourceV2, signMintApprovalV2 } from "../src/guard-v2.mjs";
import { openDrops } from "../src/drops.mjs";

const PAGE = readFileSync(APPROVAL_PAGE, "utf8");
const part = (id) => PAGE.match(new RegExp(`<script id="${id}">([\\s\\S]*?)</script>`))[1];
const page = new Function(`${part("logic")}\nreturn { CHAIN, describe, walletProblem, walletError, formatEth };`)();
const owner = ethers.Wallet.createRandom();
const addr = (b) => ethers.utils.getAddress("0x" + b.repeat(20));
const nowS = Math.floor(Date.now() / 1000);
const approval = (over = {}) => ({ guard: addr("b2"), nftContract: addr("d4"), dropSlug: "test-drop", quantity: "2", maxPricePerNftWei: "100000000000000", notBefore: String(nowS - 60), notAfter: String(nowS + 3600), id: "123", ...over });
const entry = (over = {}) => ({ telegramId: "55512345", dropId: 1, chainId: 46630, wallet: owner.address, name: "Test Drop", quantity: 1, approval: approval(), ...over });

async function server(fn, { save } = {}) {
  const w = { now: 1000, saved: [] };
  const s = createApprovalServer({ port: 0, now: () => w.now, save: save || ((q, sig) => { w.saved.push([q.dropId, sig]); return true; }) });
  w.at = await s.start();
  w.s = s;
  w.call = (path, body, { method = "POST", headers = {}, raw } = {}) => new Promise((resolve, reject) => {
    const base = `127.0.0.1:${w.at.port}`;
    const r = request({ host: "127.0.0.1", port: w.at.port, path, method, headers: { host: base, origin: `http://${base}`, "content-type": "application/json", ...headers } }, (res) => {
      let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: t, body: t.startsWith("{") ? JSON.parse(t) : null }));
    });
    r.on("error", reject);
    r.end(method === "GET" ? undefined : raw || JSON.stringify(body));
  });
  try { await fn(w); } finally { await s.stop(); }
}
const codeOf = (link) => link.split("#")[1];

test("a good signature is saved once, and the code never works again", () => server(async (w) => {
  const link = w.s.link(entry());
  assert.match(link, new RegExp(`^http://127\\.0\\.0\\.1:${w.at.port}/approve#[A-Za-z0-9_-]{43}$`));
  const code = codeOf(link);
  const shown = await w.call("/api/approval", { code });
  assert.equal(shown.status, 200);
  assert.deepEqual(shown.body.typedData.message, approval());
  const signature = await signMintApprovalV2(owner, 46630, approval());
  assert.equal((await w.call("/api/sign", { code, signature })).status, 200);
  assert.deepEqual(w.saved, [[1, signature]]);
  assert.equal((await w.call("/api/sign", { code, signature })).status, 410);
  assert.equal((await w.call("/api/approval", { code })).status, 410);
  assert.equal(w.saved.length, 1);
}));

test("the code also dies after a wrong signature, after 10 minutes, and when replaced", () => server(async (w) => {
  const good = await signMintApprovalV2(owner, 46630, approval());
  const wrong = [
    await signMintApprovalV2(ethers.Wallet.createRandom(), 46630, approval()),
    await signMintApprovalV2(owner, 4663, approval()),
    await signMintApprovalV2(owner, 46630, approval({ quantity: "3" })),
    "0x1234", undefined, 5,
  ];
  for (const signature of wrong) {
    const code = codeOf(w.s.link(entry()));
    assert.equal((await w.call("/api/sign", { code, signature })).status, 400);
    assert.equal((await w.call("/api/sign", { code, signature: good })).status, 410, "no second try");
  }
  const late = codeOf(w.s.link(entry()));
  w.now += CODE_TTL_MS - 1;
  assert.equal((await w.call("/api/approval", { code: late })).status, 200);
  w.now += 1;
  assert.equal((await w.call("/api/sign", { code: late, signature: good })).status, 410);
  const old = codeOf(w.s.link(entry()));
  const other = codeOf(w.s.link(entry({ dropId: 2 })));
  const fresh = codeOf(w.s.link(entry()));
  assert.equal((await w.call("/api/approval", { code: old })).status, 410);
  assert.equal((await w.call("/api/approval", { code: other })).status, 200);
  w.s.cancel("55512345", 1);
  assert.equal((await w.call("/api/approval", { code: fresh })).status, 410);
  assert.deepEqual(w.saved, []);
}));

test("two submissions at the same moment: only one is saved", () => server(async (w) => {
  const code = codeOf(w.s.link(entry()));
  const signature = await signMintApprovalV2(owner, 46630, approval());
  const r = await Promise.all(Array.from({ length: 8 }, () => w.call("/api/sign", { code, signature })));
  assert.equal(r.filter((x) => x.status === 200).length, 1);
  assert.equal(w.saved.length, 1);
}));

test("it listens on 127.0.0.1 only, and not on this computer's network address", () => server(async (w) => {
  assert.equal(w.at.address, "127.0.0.1");
  for (const a of Object.values(networkInterfaces()).flat().filter((i) => i.family === "IPv4" && !i.internal)) {
    await assert.rejects(new Promise((resolve, reject) => request({ host: a.address, port: w.at.port, path: "/approve", timeout: 1500 }, resolve).on("timeout", function () { this.destroy(new Error("timeout")); }).on("error", reject).end()));
  }
}));

test("other sites, other hosts and odd requests are refused without using up the code", () => server(async (w) => {
  const code = codeOf(w.s.link(entry()));
  const signature = await signMintApprovalV2(owner, 46630, approval());
  const b = { code, signature };
  assert.equal((await w.call("/api/sign", b, { headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await w.call("/api/sign", b, { headers: { origin: "null" } })).status, 403);
  assert.equal((await w.call("/api/sign", b, { headers: { host: `evil.example:${w.at.port}` } })).status, 403);
  assert.equal((await w.call("/api/sign", b, { headers: { "content-type": "text/plain" } })).status, 403);
  assert.equal((await w.call("/api/sign", null, { raw: "x".repeat(5000) })).status, 413);
  assert.equal((await w.call("/api/sign", null, { raw: "{" })).status, 400);
  assert.equal((await w.call("/api/sign", null, { raw: "null" })).status, 400);
  assert.equal((await w.call("/.env", null, { method: "GET" })).status, 404);
  assert.equal((await w.call("/../.env", null, { method: "GET" })).status, 404);
  assert.equal((await w.call("/api/sign", b)).status, 200);
}));

test("the page: served as it is in the repo, locked down, and loads nothing", () => server(async (w) => {
  const r = await w.call("/approve", null, { method: "GET" });
  assert.equal(r.text, PAGE);
  const csp = r.headers["content-security-policy"];
  assert.match(csp, /^default-src 'none'; script-src 'sha256-[^ ]+ 'sha256-[^ ]+; .*connect-src 'self'.*frame-ancestors 'none'$/);
  assert.equal(r.headers["cache-control"], "no-store");
  assert.equal(r.headers["access-control-allow-origin"], undefined);
  assert.throws(() => pageHeaders(PAGE.replace("</body>", "<script id=\"x\">1</script></body>")), /2 scripts/);
  assert.doesNotMatch(PAGE, /\b(src|href|action)\s*=|<(link|img|iframe|form|object|embed|base)\b/i);
  for (const banned of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "localStorage", "sessionStorage", "cookie", "personal_sign", "eth_sendTransaction", "eth_sign\""]) assert.ok(!PAGE.includes(banned), banned);
}));

test("the page shows what is signed, and refuses anything but a testnet mint approval", () => {
  const make = (over = {}) => ({ wallet: owner.address, name: "Test Drop", quantity: 1, typedData: structuredClone({ ...approvalTypedData(46630, approval()), ...over }) });
  const rows = Object.fromEntries(page.describe(make()));
  assert.equal(rows.Chain, "Robinhood Chain testnet (46630)");
  assert.match(rows["How many"], /^1 now\. Your wallet already minted 1, so the approval says 2 in total$/);
  assert.equal(rows["Most you'll pay"], "0.0001 ETH each, 0.0001 ETH in all, plus gas");
  assert.equal(rows["NFT contract"], addr("d4"));
  assert.equal(rows["Your guard"], addr("b2"));
  assert.throws(() => page.describe(make({ domain: { name: "Mint Guard", version: "2", chainId: 4663 } })), /isn't a Mint Guard approval/);
  assert.throws(() => page.describe(make({ primaryType: "Permit" })), /isn't a Mint Guard approval/);
  assert.throws(() => page.describe(make({ message: { ...approval(), extra: "1" } })), /unexpected fields/);
  for (const eth of ["0", "0.000000000000000001", "1", "12.5", "0.0001"]) assert.equal(page.formatEth(ethers.utils.parseEther(eth).toString()), eth);
});

test("the page refuses the wrong chain, no account, or the wrong account", () => {
  assert.equal(Number(page.CHAIN.hex), 46630);
  assert.equal(page.walletProblem("0xb626", owner.address.toLowerCase(), owner.address), null);
  assert.match(page.walletProblem("0x1237", owner.address, owner.address), /different chain \(4663\)/);
  assert.match(page.walletProblem("0x1", owner.address, owner.address), /different chain/);
  assert.match(page.walletProblem(undefined, owner.address, owner.address), /different chain/);
  assert.match(page.walletProblem("0xb626", undefined, owner.address), /Connect/);
  assert.match(page.walletProblem("0xb626", addr("99"), owner.address), /must be signed by/);
});

// A wallet like MetaMask: permission is per chain, and a page that has it only
// for another chain gets 4100 when it asks to sign.
function fakeWallet({ switchAsks = true, canRevoke = true } = {}) {
  const w = { chain: "0x1", known: ["0x1"], allowed: null, calls: [], cancelConnect: false };
  const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
  w.request = async ({ method, params }) => {
    w.calls.push(method);
    if (method === "eth_chainId") return w.chain;
    if (method === "eth_accounts") return w.allowed ? [owner.address.toLowerCase()] : [];
    if (method === "eth_requestAccounts") {
      if (w.cancelConnect) fail(4001, "User rejected the request.");
      w.allowed = w.allowed || [w.chain]; // already connected: returns without asking
      return [owner.address.toLowerCase()];
    }
    if (method === "wallet_switchEthereumChain") {
      if (!w.known.includes(params[0].chainId)) fail(4902, "Unrecognized chain ID");
      w.chain = params[0].chainId;
      if (switchAsks && w.allowed && !w.allowed.includes(w.chain)) w.allowed.push(w.chain);
      return null;
    }
    if (method === "wallet_addEthereumChain") { w.known.push(params[0].chainId); w.chain = params[0].chainId; return null; } // no permission for it
    if (method === "wallet_revokePermissions") { if (!canRevoke) fail(-32601, "Method not found"); w.allowed = null; return null; }
    assert.equal(method, "eth_signTypedData_v4");
    if (!w.allowed || !w.allowed.includes(w.chain)) fail(4100, "The requested account and/or method has not been authorized by the user.");
    return "0x51";
  };
  return w;
}

// Runs the page's own wiring on a small stand-in for the browser.
async function openPage(wallet) {
  const els = {};
  const el = () => ({ on: {}, textContent: "", className: "", disabled: false, hidden: false, append() {}, addEventListener(t, f) { this.on[t] = f; } });
  const ui = { sent: [], text: () => els.status.textContent, canSign: () => !els.sign.disabled, click: (id) => els[id].on.click(), $: (id) => (els[id] ||= el()) };
  ui.$("sign").disabled = true;
  const e = entry();
  const fetch = async (path, { body }) => { if (path === "/api/sign") ui.sent.push(JSON.parse(body)); return { ok: true, json: async () => (path === "/api/sign" ? { ok: true } : { wallet: owner.address, name: e.name, quantity: 1, typedData: approvalTypedData(46630, e.approval) }) }; };
  new Function("document", "location", "history", "window", "fetch", "Event", `${part("logic")}\n${part("ui")}`)(
    { getElementById: ui.$, createElement: el }, { hash: "#CODE", pathname: "/approve" }, { replaceState() {} }, { ethereum: wallet, addEventListener() {}, dispatchEvent() {} }, fetch, class {});
  await new Promise((r) => setImmediate(r));
  assert.equal(ui.$("main").hidden, false, ui.$("load").textContent);
  return ui;
}

test("a wallet that doesn't know the chain: adding it also asks for permission, so signing works first time", async () => {
  const w = fakeWallet();
  const ui = await openPage(w);
  await ui.click("connect");
  assert.match(ui.text(), /different chain \(1\)/);
  await ui.click("switch");
  assert.match(ui.text(), /Ready to sign/);
  await ui.click("sign");
  assert.match(ui.text(), /✓ Approved/);
  assert.deepEqual(ui.sent, [{ code: "CODE", signature: "0x51" }]);
  assert.ok(!w.calls.includes("wallet_revokePermissions"), "permission isn't dropped when nothing is wrong");
});

test("a wallet that refuses to sign for lack of permission: the page says so, and connecting again fixes it", async () => {
  const w = fakeWallet({ switchAsks: false });
  const ui = await openPage(w);
  await ui.click("connect");
  await ui.click("switch");
  await ui.click("sign");
  assert.match(ui.text(), /hasn't given this page permission[^]*Nothing was signed\. Click Connect wallet again/);
  assert.doesNotMatch(ui.text(), /keeps happening/);
  assert.equal(ui.canSign(), false);
  w.cancelConnect = true;
  await ui.click("connect");
  assert.match(ui.text(), /You cancelled it/);
  assert.equal(ui.canSign(), false);
  w.cancelConnect = false;
  await ui.click("connect");
  assert.equal(ui.canSign(), true, ui.text());
  await ui.click("sign");
  assert.match(ui.text(), /✓ Approved/);
  assert.equal(ui.sent.length, 1);
});

test("a wallet that can't drop permissions: the second refusal says what to do by hand", async () => {
  const ui = await openPage(fakeWallet({ switchAsks: false, canRevoke: false }));
  for (const id of ["connect", "switch", "sign", "connect", "sign"]) await ui.click(id);
  assert.match(ui.text(), /keeps happening: in your wallet, select Robinhood Chain testnet, disconnect this site/);
  assert.deepEqual(ui.sent, []);
});

test("the real v2 guard accepts the stored approval and signature", async () => {
  const a = approval();
  const signature = await signMintApprovalV2(owner, 46630, a);
  const source = guardSourceV2({ chainId: 46630, maxSpendWei: "1000000000000000", owner: owner.address, vault: addr("c3") });
  const main = new Function("Lit", "ethers", `${source}\nreturn main;`)({ Actions: {} }, ethers);
  const run = (approval, sig) => main({ op: "mint", approval, signature: sig, quantity: 1, wrapped: "", mintTx: {} });
  // It gets past the signature and the ceiling, and stops at the missing key blob.
  assert.match((await run(a, signature)).reason, /key blob\) is missing/);
  assert.match((await run({ ...a, quantity: "3" }, signature)).reason, /not signed by this guard's owner/);
});

test("saving an approval: only for the limits that were signed, once; an old database is upgraded", () => {
  const path = join(mkdtempSync(join(tmpdir(), "appr-")), "drops.db");
  const a = openDrops(path);
  const u = { chainId: 46630, wallet: owner.address, guard: addr("b2") };
  a.add("55512345", u, { nftContract: addr("d4"), dropSlug: "test-drop", name: "x", stages: [] }, nowS);
  a.setLimits("55512345", 1, { stage: {}, quantity: 1, approvalQuantity: 2, maxPriceWei: "100000000000000" });
  assert.equal(a.approve("55512345", 1, approval(), "0x00"), false, "not confirmed yet");
  a.confirm("55512345", 1);
  for (const bad of [{ quantity: "3" }, { maxPricePerNftWei: "5" }, { nftContract: addr("99") }, { guard: addr("99") }]) assert.equal(a.approve("55512345", 1, approval(bad), "0x00"), false);
  assert.equal(a.approve("66612345", 1, approval(), "0x00"), false);
  assert.equal(a.approve("55512345", 1, approval(), "0xab"), true);
  assert.equal(a.approve("55512345", 1, approval(), "0xcd"), false);
  assert.equal(a.setLimits("55512345", 1, { stage: {}, quantity: 1, approvalQuantity: 2, maxPriceWei: "5" }), false, "approved limits are fixed");
  assert.deepEqual([a.get("55512345", 1).approval, a.get("55512345", 1).signature], [approval(), "0xab"]);
  a.close();
  // Back to version 2, as Milestone 5 makes it, then reopen: nothing is lost.
  const toV2 = "DROP TABLE mints; ALTER TABLE drops DROP COLUMN reminded_s; ALTER TABLE drops DROP COLUMN asked_s;";
  let db = new DatabaseSync(path);
  db.exec(`${toV2} PRAGMA user_version = 2;`);
  db.close();
  const v2 = openDrops(path);
  assert.deepEqual([v2.get("55512345", 1).signature, v2.get("55512345", 1).mint, v2.waiting().length], ["0xab", null, 1]);
  v2.close();
  // Back to version 1, as the steps 1-3 commit makes it.
  db = new DatabaseSync(path);
  db.exec(toV2 + "ALTER TABLE drops DROP COLUMN approval; ALTER TABLE drops DROP COLUMN signature; PRAGMA user_version = 1;");
  db.close();
  const b = openDrops(path);
  assert.equal(b.get("55512345", 1).signature, null);
  b.close();
});

test("on a server: links and checks use the public https name, and only that name", async () => {
  const site = "https://my-name.duckdns.org";
  const saved = [];
  const s = createApprovalServer({ port: 0, publicUrl: site, save: (q, sig) => { saved.push(sig); return true; } });
  const at = await s.start();
  assert.equal(at.address, "127.0.0.1", "still only reachable through Caddy");
  const call = (path, body, headers = {}) => new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port: at.port, path, method: body ? "POST" : "GET", headers: { host: "my-name.duckdns.org", origin: site, "content-type": "application/json", ...headers } }, (res) => { res.resume(); res.on("end", () => resolve(res)); });
    r.on("error", reject);
    r.end(body && JSON.stringify(body));
  });
  try {
    const link = s.link(entry());
    assert.match(link, /^https:\/\/my-name\.duckdns\.org\/approve#[A-Za-z0-9_-]{43}$/);
    const page = await call("/approve");
    assert.equal(page.statusCode, 200);
    assert.equal(page.headers["strict-transport-security"], "max-age=31536000");
    const b = { code: codeOf(link), signature: await signMintApprovalV2(owner, 46630, approval()) };
    const local = `127.0.0.1:${at.port}`;
    for (const h of [{ host: local }, { origin: `http://${local}` }, { origin: "http://my-name.duckdns.org" }, { origin: "https://evil.my-name.duckdns.org" }, { host: "other.duckdns.org" }]) assert.equal((await call("/api/sign", b, h)).statusCode, 403, JSON.stringify(h));
    assert.equal((await call("/api/sign", b)).statusCode, 200);
    assert.deepEqual(saved, [b.signature]);
  } finally { await s.stop(); }
});
