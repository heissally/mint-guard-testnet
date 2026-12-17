// Clock test: runs lit-actions/clocktest.js inside Lit a few times. Each run
// finds the exact moment Cloudflare's clock ticks to a new second ("real
// time"), then the moment one target ticks: the chain (latest block on the
// public RPC) or OpenSea (its Date header). Runs alternate between the two.
// Signs nothing, sends nothing.
//
// Usage: npm run clocktest              (4 runs: chain, OpenSea, chain, OpenSea)
//        npm run clocktest -- --runs 6
//
// Cost: each Lit run takes about 3 to 6 seconds, so about $0.03 to $0.06.
// For the OpenSea runs, the OpenSea key from .env is passed to the Lit Action
// (Lit is asked not to log it) for up to about 22 read-only calls.

import { readActionCode } from "../src/load-action.mjs";
import { runLitAction } from "../src/lit.mjs";

const ACTION_FILE = "lit-actions/clocktest.js";
const args = process.argv.slice(2);
const runsArg = args.indexOf("--runs");
const runs = Math.min(Math.max(Number(runsArg !== -1 ? args[runsArg + 1] : 4), 1), 8);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sign = (ms) => (typeof ms !== "number" || Number.isNaN(ms) ? "?" : ms >= 0 ? `+${ms}` : `${ms}`);

const code = readActionCode(ACTION_FILE);
const results = { chain: [], opensea: [], lit: [] };

console.log(`Running the clock test inside Lit ${runs} time(s), 10 s apart...`);
for (let i = 0; i < runs; i++) {
  if (i > 0) await sleep(10_000);
  const target = i % 2 === 0 ? "chain" : "opensea";
  if (target === "opensea" && !process.env.OPENSEA_API_KEY) {
    console.log(`\nrun ${i + 1}: skipped, no OPENSEA_API_KEY in .env`);
    continue;
  }
  const jsParams = target === "opensea" ? { target, openseaApiKey: process.env.OPENSEA_API_KEY } : { target };
  const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams });
  const res = r.response && typeof r.response === "object" ? r.response : null;
  console.log(`\nrun ${i + 1} (${target}) at ${new Date().toISOString().slice(11, 19)} UTC, whole Lit call ${r.ms} ms${res ? `, ${res.version}, ${res.requestsUsed} requests` : ""}`);
  if (r.hasError || !res) {
    console.log(`  Lit reported an error or an unexpected answer. Logs: ${r.logs}`);
    continue;
  }
  if (res.error) console.log(`  ${res.error}`);

  const cf = res.cloudflare || {};
  if (!cf.found) {
    console.log(`  Cloudflare tick not found (${cf.error || "unknown reason"}), so nothing else can be measured in this run.`);
    continue;
  }
  console.log(`  Real time (Cloudflare tick): pinned to +/- ${res.realTimePlusMinusMs} ms (coarse ${cf.coarseWidthMs} ms, ${cf.passes} narrowing passes, ${cf.requests} requests, ~${cf.medianRttMs} ms each)`);
  console.log(`  Lit's Date.now() vs real time: ${sign(res.litDateNowAheadMs)} ms (+ means Lit is ahead)`);
  results.lit.push(res.litDateNowAheadMs);

  const t = res.targetTick || {};
  const name = target === "chain" ? "Chain (public RPC) ticks" : "OpenSea Date header ticks";
  if (!t.found) {
    console.log(`  ${name}: not found (${t.error || "unknown reason"})`);
    continue;
  }
  console.log(`  ${name} between ${sign(t.fromMs)} and ${sign(t.toMs)} ms after the real second begins (window ${t.widthMs} ms, ${t.passes} narrowing passes, ${t.requests} requests, ~${t.medianRttMs} ms each)`);
  results[target].push(`${sign(t.fromMs)}..${sign(t.toMs)}`);
}

console.log("\nSummary (real time = the moment Cloudflare's clock ticks):");
console.log(`  Lit's Date.now() ahead of real time: ${results.lit.length ? results.lit.map((x) => `${sign(x)} ms`).join(", ") : "?"}`);
console.log(`  Chain (public RPC) shows a new second: ${results.chain.length ? results.chain.map((x) => `${x} ms`).join(", ") : "?"}`);
console.log(`  OpenSea's Date header ticks:           ${results.opensea.length ? results.opensea.map((x) => `${x} ms`).join(", ") : "?"}`);
console.log("  (Windows are in real time, relative to the start of the second. A window around 0 means on time; positive means late.)");
