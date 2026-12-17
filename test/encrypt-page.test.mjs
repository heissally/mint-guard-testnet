// Tests for the local encryption page (tools/encrypt-key.html).
//
// - The committed page is exactly what `npm run page:build` makes.
// - Its security policy blocks every network request, and its own code uses no
//   network, storage or HTML-injection APIs.
// - Its code, run here with the same ethers, accepts exactly what the v2
//   guard's "address" op returns, and makes blobs the v2 guard opens to the
//   right wallet (through "wrap" and "check", with a fake vault).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { ethers } from "ethers";
import { buildPage, PAGE_OUTPUT, PAGE_TEMPLATE } from "../scripts/encrypt-page-build.mjs";
import { guardSourceV2 } from "../src/guard-v2.mjs";
import { openWrappedKeyAddress } from "../src/keywrap.mjs";

const PAGE = readFileSync(PAGE_OUTPUT, "utf8");
const TEMPLATE = readFileSync(PAGE_TEMPLATE, "utf8");
const script = (id) => {
  const m = PAGE.match(new RegExp(`<script id="${id}">([\\s\\S]*?)</script>`));
  assert.ok(m, `script ${id} is in the page`);
  return m[1];
};
const LOGIC = script("logic");
const UI = script("ui");
const page = new Function("ethers", "crypto", `${LOGIC}\nreturn { readGuardDetails, walletFromKey, wrapForGuard, canEncrypt };`)(ethers, globalThis.crypto);

// ---- a v2 guard with a fake Lit (action key + a vault that really encrypts) ---------

const vaultKey = (id) => createHash("sha256").update("fake vault " + id.toLowerCase()).digest();
function makeGuard(chainId = 4663) {
  const owner = ethers.Wallet.createRandom();
  const action = ethers.Wallet.createRandom();
  const vault = ethers.Wallet.createRandom().address;
  const Lit = {
    Actions: {
      getLitActionPrivateKey: async () => action.privateKey,
      Encrypt: async ({ pkpId, message }) => {
        assert.equal(pkpId, vault);
        const iv = randomBytes(12);
        const c = createCipheriv("aes-256-gcm", vaultKey(pkpId), iv);
        return Buffer.concat([iv, c.update(message, "utf8"), c.final(), c.getAuthTag()]).toString("base64");
      },
      Decrypt: async ({ pkpId, ciphertext }) => {
        assert.equal(pkpId, vault);
        const b = Buffer.from(ciphertext, "base64");
        const d = createDecipheriv("aes-256-gcm", vaultKey(pkpId), b.subarray(0, 12));
        d.setAuthTag(b.subarray(b.length - 16));
        return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString("utf8");
      },
    },
  };
  const source = guardSourceV2({ chainId, maxSpendWei: "100000000000000000", owner: owner.address, vault });
  const main = new Function("Lit", "ethers", `${source}\nreturn main;`)(Lit, ethers);
  return { owner, action, vault, main, chainId };
}

// ---- the file itself -------------------------------------------------------------------

test("the committed page is exactly a fresh build (run npm run page:build if this fails)", () => {
  assert.equal(PAGE, buildPage().html);
});

test("the page's security policy blocks all network access and allows only its own scripts", () => {
  const csp = PAGE.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)[1];
  for (const rule of ["default-src 'none'", "connect-src 'none'", "img-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-src 'none'", "worker-src 'none'", "object-src 'none'"]) {
    assert.ok(csp.includes(rule), `missing: ${rule}`);
  }
  const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src"));
  assert.doesNotMatch(scriptSrc, /unsafe|http|\*/, "scripts are allowed only by hash");
  assert.equal((scriptSrc.match(/'sha256-/g) || []).length, 3);
  assert.ok(PAGE.indexOf("Content-Security-Policy") < PAGE.indexOf("<script"), "the policy comes before any script");
});

test("without encryption support the page says so before a key can be typed", () => {
  assert.equal(page.canEncrypt(globalThis.crypto), true);
  for (const c of [undefined, null, {}, { getRandomValues() {} }, { subtle: undefined, getRandomValues() {} }]) assert.equal(page.canEncrypt(c), false);
  assert.ok(UI.indexOf("canEncrypt(window.crypto)") < UI.indexOf("addEventListener"), "checked before anything else");
});

test("the page (outside the embedded library) loads nothing from anywhere", () => {
  assert.doesNotMatch(TEMPLATE, /\b(src|href|action)\s*=/i, "no src, href or action attributes");
  assert.doesNotMatch(TEMPLATE, /<(link|img|iframe|form|object|embed|base)\b/i);
  assert.doesNotMatch(TEMPLATE, /https?:\/\//i);
});

test("the page's own code uses no network, storage or HTML-injection APIs", () => {
  for (const code of [LOGIC, UI]) {
    for (const banned of ["fetch", "XMLHttpRequest", "WebSocket", "sendBeacon", "EventSource", "localStorage", "sessionStorage", "indexedDB", "cookie", "window.open", "location", "import(", "eval(", "Function(", "innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "postMessage"]) {
      assert.ok(!code.includes(banned), `page code must not use ${banned}`);
    }
  }
  assert.match(UI, /\$\("key"\)\.value = ""/, "the key is cleared after encrypting");
});

// ---- the page's code with the real v2 guard -----------------------------------------------

test("the page accepts the guard's own address answer, and its blob opens in the v2 guard", async () => {
  for (const chainId of [4663, 46630]) {
    const g = makeGuard(chainId);
    const address = await g.main({ op: "address" });
    assert.equal(address.ok, true, address.reason);
    const details = page.readGuardDetails(JSON.stringify(address)); // exactly what the bot passes on
    assert.equal(details.guard, g.action.address);
    assert.equal(details.owner, g.owner.address);
    assert.equal(details.chainId, chainId);
    assert.equal(details.vault, g.vault);
    assert.equal(details.maxSpendEth, "0.1", "the page shows the ceiling the guard was built with");

    const blob = await page.wrapForGuard(details, page.walletFromKey(g.owner.privateKey));
    assert.deepEqual(Object.keys(blob), ["v", "epk", "iv", "ct"]);
    assert.ok(!JSON.stringify(blob).toLowerCase().includes(g.owner.privateKey.slice(2).toLowerCase()));

    const wrapped = await g.main({ op: "wrap", inner: blob });
    assert.equal(wrapped.ok, true, wrapped.reason);
    const check = await g.main({ op: "check", wrapped: wrapped.wrapped });
    assert.equal(check.ok, true, check.reason);
    assert.equal(check.wallet, g.owner.address);
    assert.equal(check.isOwner, true);

    // The same scheme as src/keywrap.mjs.
    assert.equal(await openWrappedKeyAddress({ guardPrivateKey: g.action.privateKey, blob, chainId, owner: g.owner.address }), g.owner.address);
  }
});

test("the page accepts a key with or without 0x, and refuses anything else", () => {
  const w = ethers.Wallet.createRandom();
  assert.equal(page.walletFromKey(w.privateKey).address, w.address);
  assert.equal(page.walletFromKey("  " + w.privateKey.slice(2) + "\n").address, w.address);
  for (const bad of [w.mnemonic.phrase, w.address, w.privateKey.slice(0, 60), "0x" + "0".repeat(64), ""]) {
    assert.throws(() => page.walletFromKey(bad), /private key/, bad.slice(0, 20));
  }
});

test("the page refuses to encrypt a key that isn't the guard's wallet", async () => {
  const g = makeGuard();
  const details = page.readGuardDetails(JSON.stringify(await g.main({ op: "address" })));
  await assert.rejects(page.wrapForGuard(details, ethers.Wallet.createRandom()), /built for/);
});

test("the page refuses changed or mistyped guard details", async () => {
  const g = makeGuard();
  const good = await g.main({ op: "address" });
  const other = ethers.Wallet.createRandom();
  const cases = [
    ["not JSON", "hello", /aren't valid guard details/],
    ["a v1 guard", JSON.stringify({ ...good, version: "mint-guard-v1" }), /different guard version/],
    ["an unknown chain", JSON.stringify({ ...good, chainId: 1 }), /unknown chain/],
    ["a guard id that isn't its key's (someone swapped the key)", JSON.stringify({ ...good, encryptionPublicKey: other.publicKey }), /doesn't match its encryption key/],
    ["a guard id changed", JSON.stringify({ ...good, guard: other.address }), /doesn't match its encryption key/],
    ["a malformed key", JSON.stringify({ ...good, encryptionPublicKey: other.address }), /encryption key is missing or malformed/],
    ["no wallet", JSON.stringify({ ...good, owner: undefined }), /owner/],
    ["no spending ceiling", JSON.stringify({ ...good, maxSpendWei: undefined }), /spending ceiling/],
    ["a ceiling in hex", JSON.stringify({ ...good, maxSpendWei: "0x10" }), /spending ceiling/],
    ["no vault", JSON.stringify({ ...good, vault: undefined }), /vault/],
  ];
  for (const [name, text, reason] of cases) assert.throws(() => page.readGuardDetails(text), reason, name);
});
