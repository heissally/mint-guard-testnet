// Milestone 3 step 8: the crypto probe for option D (Lit only: no chain, no money).
//
// Usage: npm run probe:crypto
//
// Makes a THROWAWAY test wallet key on this computer (never funded, never shown,
// never saved), encrypts it to the probe action's own key (the inner layer, as
// the encryption page will), and asks the probe, running in Lit, to:
//   1. report its public key and whether WebCrypto is available;
//   2. wrap the blob with our PKP, unwrap it and open the inner layer;
//   3. open the wrapped blob again in a SEPARATE run;
//   4. count how many Encrypt, Decrypt and action-key calls one run allows.
// It prints only wallet addresses, yes/no answers and timings.
// Cost: 6 short Lit runs, about $0.06 to $0.15 of Lit credit.

import { mkdirSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { runLitAction } from "../src/lit.mjs";
import { readActionCode } from "../src/load-action.mjs";
import { requirePkpAddress } from "../src/chains.mjs";
import { wrapKeyForGuard } from "../src/keywrap.mjs";

const ACTION = "lit-actions/cryptoprobe.js";
const CHAIN_ID = 46630; // only a label inside the blob: nothing touches a chain
const code = readActionCode(ACTION);
const pkpId = requirePkpAddress();

async function call(params) {
  const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: params });
  const res = r.response && typeof r.response === "object" ? r.response : null;
  if (r.hasError || !res) throw new Error(`Lit reported an error or an unexpected answer. Logs: ${String(r.logs).slice(0, 300)}`);
  return { res, ms: r.ms };
}
const yes = (b) => (b ? "yes" : "NO");
const results = {};

// 1. Info
console.log(`Probe: ${ACTION}, PKP ${pkpId}\n`);
const info = await call({ op: "info" });
results.info = info.res;
const rt = info.res.runtime;
console.log(`1. Inside Lit (${info.ms} ms run):`);
console.log(`   probe's own key address  ${info.res.actionAddress}`);
console.log(`   WebCrypto available       ${yes(rt.hasSubtle)} (self-test: ${rt.webCryptoSelfTest})`);
console.log(`   Lit.Actions.Encrypt       ${rt.litEncrypt}, Decrypt ${rt.litDecrypt}`);
console.log(`   ethers                    ${rt.ethersVersion}`);
if (rt.webCryptoSelfTest !== "passed") {
  console.log("\nWebCrypto doesn't work inside Lit, so the inner layer needs another plan. Stopping here; paste this output back.");
  process.exit(1);
}

// 2. Round trip with a throwaway key
const testWallet = ethers.Wallet.createRandom(); // stands in for a user's WL wallet; never funded or shown
const inner = await wrapKeyForGuard({ privateKey: testWallet.privateKey, guardPublicKey: info.res.actionPublicKey, chainId: CHAIN_ID, owner: testWallet.address });
const rtp = await call({ op: "roundtrip", pkpId, chainId: CHAIN_ID, owner: testWallet.address, inner });
results.roundtrip = { ...rtp.res, wrapped: undefined };
console.log(`\n2. Both layers in one run (${rtp.ms} ms run), throwaway test wallet ${testWallet.address}:`);
if (!rtp.res.ok) {
  console.log(`   FAILED: ${rtp.res.reason}\n\nPaste this output back.`);
  process.exit(1);
}
const m = rtp.res.ms;
console.log(`   outer layer (PKP)         wrapped in ${m.outerEncrypt} ms, unwrapped in ${m.outerDecrypt} ms, same blob back: ${yes(rtp.res.sameAfterUnwrap)}`);
console.log(`   inner layer (action key)  key in ${m.actionKey} ms, opened in ${m.innerOpen} ms`);
console.log(`   opened to the right wallet ${yes(rtp.res.matchesOwner)} (${rtp.res.address})`);
console.log(`   tampered blob refused     ${yes(rtp.res.tamperedRefused)}`);
console.log(`   blob for another wallet   refused: ${yes(rtp.res.wrongOwnerRefused)}`);

// 3. Open it again in a separate run
const un = await call({ op: "unwrap", pkpId, chainId: CHAIN_ID, owner: testWallet.address, wrapped: rtp.res.wrapped });
results.unwrap = un.res;
console.log(`\n3. Wrapped blob opened in a later run (${un.ms} ms run):`);
if (!un.res.ok) console.log(`   FAILED: ${un.res.reason}`);
else console.log(`   opened to the right wallet ${yes(un.res.matchesOwner)}; outer ${un.res.ms.outerDecrypt} ms, key + inner ${un.res.ms.actionKeyAndInnerOpen} ms`);

// 4. Key-operation limits
console.log("\n4. How many key operations one run allows (Lit documents 10 for key calls):");
results.limits = {};
for (const kind of ["actionkey", "encrypt", "decrypt"]) {
  const l = await call({ op: "limit", pkpId, kind });
  results.limits[kind] = l.res;
  if (!l.res.ok) {
    console.log(`   ${kind.padEnd(10)} FAILED: ${l.res.reason}`);
    continue;
  }
  const pre = l.res.encryptsBefore ? ` (after ${l.res.encryptsBefore} Encrypt)` : "";
  const stop = l.res.firstError ? `then stopped: ${l.res.firstError}` : `no limit hit within ${l.res.tried}`;
  console.log(`   ${kind.padEnd(10)} ${l.res.succeeded} calls succeeded${pre}, ${stop}`);
}

const good = rtp.res.sameAfterUnwrap && rtp.res.matchesOwner && rtp.res.tamperedRefused && rtp.res.wrongOwnerRefused && un.res.ok && un.res.matchesOwner;
console.log(good ? "\nBoth layers work inside Lit: option D is possible as designed." : "\nNot everything worked. Paste this output back.");

mkdirSync("out", { recursive: true });
const file = `out/cryptoprobe-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(file, JSON.stringify(results, null, 2) + "\n");
console.log(`Saved to ${file} (out/ is not committed). The throwaway key was never saved.`);
