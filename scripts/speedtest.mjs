// Speed test for a whitelist FCFS race. Measures every step twice: from inside
// Lit (lit-actions/speedtest.js) and from this computer. Sends no transaction
// and mints nothing.
//
// Usage: npm run speedtest                                  (no OpenSea part)
//        npm run speedtest -- --slug some-drop              (also times OpenSea's API)
//        npm run speedtest -- --slug some-drop --runs 3 --gap 20
//
// The Lit runs go FIRST, spaced --gap seconds apart (default 20), and this
// computer's own OpenSea calls go LAST. That way, if OpenSea refuses Lit, we
// know it wasn't because this computer used the key just before.
//
// Cost: each Lit run is billed at $0.01 per second, about $0.03 to $0.05.
// With --slug, the OpenSea key from .env is passed to the Lit Action (Lit is
// asked not to log it) and used for 4 OpenSea calls per run.

import { readActionCode } from "../src/load-action.mjs";
import { runLitAction } from "../src/lit.mjs";
import { opensea } from "../src/opensea.mjs";
import { requirePkpAddress } from "../src/chains.mjs";

const ACTION_FILE = "lit-actions/speedtest.js";
const RPC = "https://rpc.mainnet.chain.robinhood.com";
const SEQUENCER = "https://sequencer.mainnet.chain.robinhood.com";

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.indexOf(name) !== -1 ? args[args.indexOf(name) + 1] : fallback);
const slug = opt("--slug", null);
const runs = Math.min(Math.max(Number(opt("--runs", 3)), 1), 10);
const gapSeconds = Math.min(Math.max(Number(opt("--gap", 20)), 0), 120);
const minter = requirePkpAddress();

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
const show = (label, ms) => console.log(`  ${label.padEnd(34)} ${ms.map((x) => `${x}`).join(", ")} ms   (middle ${median(ms)} ms)`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const time = (unix) => (unix ? new Date(Number(unix) * 1000).toISOString().slice(11, 19) : "?");

// One line per OpenSea answer from inside Lit, with the details for errors.
function describe(r) {
  if (!r) return "no answer";
  if (r.error) return `failed: ${r.error} (${r.ms} ms)`;
  const rl = r.rateLimit || {};
  let line = `HTTP ${r.http}${r.code ? ` ${r.code}` : ""} in ${r.ms} ms, rate limit ${rl.remaining ?? "?"} left of ${rl.limit ?? "?"} (resets ${time(rl.reset)})`;
  if (r.http !== 200) {
    line += `\n        retry-after ${r.retryAfter ?? "none"}, content-type ${r.contentType ?? "?"}, server ${r.server ?? "?"}`;
    line += `\n        body: ${r.bodyStart || "(empty)"}`;
  }
  return line;
}

async function timeMany(fn, n) {
  const ms = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await fn().catch(() => null);
    ms.push(Math.round(performance.now() - t));
  }
  return ms;
}
const rpc = (url, method) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }),
  }).then((r) => r.text());

// 1. From inside Lit, several runs spaced apart.
const code = readActionCode(ACTION_FILE);
const jsParams = slug ? { openseaApiKey: process.env.OPENSEA_API_KEY, slug, minter } : {};
const totals = [];
const results = [];
console.log(`Running the speed test inside Lit ${runs} time(s), ${gapSeconds} s apart...`);
for (let i = 0; i < runs; i++) {
  if (i > 0 && gapSeconds) await sleep(gapSeconds * 1000);
  const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams });
  totals.push(r.ms);
  const res = r.response && typeof r.response === "object" ? r.response : null;
  results.push(res);
  console.log(`\n  run ${i + 1} at ${new Date().toISOString().slice(11, 19)} UTC, whole Lit call ${r.ms} ms${res ? ` (${res.version})` : ""}`);
  if (r.hasError || !res) {
    console.log(`    Lit reported an error or an unexpected answer. Logs: ${r.logs}`);
    continue;
  }
  if (res.openseaBuildMint) {
    console.log(`    build mint: ${describe(res.openseaBuildMint)}`);
    res.openseaGetDrop.forEach((g, j) => console.log(`    get drop ${j + 1}: ${describe(g)}`));
  }
}
console.log("");
show("whole Lit call (here -> Lit -> here)", totals);

const last = [...results].reverse().find(Boolean);
if (!last) {
  console.log("No Lit run gave a usable answer.");
  process.exit(1);
}
console.log("\nFrom INSIDE Lit (last good run):");
console.log(`  nearest Cloudflare data centre: ${last.location?.colo || "?"} (${last.location?.country || "?"})`);
show("Robinhood RPC", last.rpc.ms);
show("Robinhood sequencer", last.sequencer.ms);
console.log(`  get action key: ${last.signing.getKeyMs} ms, sign a transaction: ${last.signing.signMs} ms`);
if (last.clock && last.clock.samples) {
  console.log(`  Lit's clock minus block time, ${last.clock.samples.length} samples: ${last.clock.samples.join(", ")} s`);
  console.log(`  -> Lit's clock is at most ${last.clock.smallest.toFixed(2)} s ahead of the chain (smaller is better; up to ~0.1 s is just block age)`);
}

// 2. From this computer, AFTER the Lit runs.
console.log("\nFrom THIS computer (after the Lit runs):");
const trace = await fetch("https://www.cloudflare.com/cdn-cgi/trace").then((r) => r.text()).catch(() => "");
console.log(`  nearest Cloudflare data centre: ${/colo=([A-Z]+)/.exec(trace)?.[1] || "?"}`);
const here = {
  rpc: await timeMany(() => rpc(RPC, "eth_blockNumber"), 5),
  sequencer: await timeMany(() => rpc(SEQUENCER, "eth_chainId"), 5),
};
show("Robinhood RPC", here.rpc);
show("Robinhood sequencer", here.sequencer);
if (slug) {
  const t = performance.now();
  const built = await opensea(`/drops/${slug}/mint`, { method: "POST", body: { minter, quantity: 1, skip_balance_check: true } });
  here.osBuild = [Math.round(performance.now() - t)];
  const rl = built.rateLimit;
  console.log(`  build mint: HTTP ${built.status}${built.body.code ? ` ${built.body.code}` : ""} in ${here.osBuild[0]} ms, rate limit ${rl.remaining ?? "?"} left of ${rl.limit ?? "?"} (resets ${time(rl.reset)})`);
}

// 3. The two ways to run a whitelist race.
const warm = (ms) => median(ms.slice(1).length ? ms.slice(1) : ms); // ignore the first (cold) call
console.log("\nEstimated time from 'stage opens' to 'mint reaches the sequencer':");
const goodBuild = results.filter((r) => r && r.openseaBuildMint && r.openseaBuildMint.http === 200).map((r) => r.openseaBuildMint.ms);
if (slug && here.osBuild) {
  const a = here.osBuild[0] + warm(totals) + warm(here.sequencer);
  console.log(`  A. this computer asks OpenSea, then Lit signs, then this computer sends: ~${a} ms`);
}
if (slug && goodBuild.length) {
  const b = median(goodBuild) + last.signing.getKeyMs + last.signing.signMs + warm(last.sequencer.ms);
  console.log(`  B. all inside one Lit run that is already waiting:                 ~${b} ms (from ${goodBuild.length} real build-mint answer(s))`);
} else if (slug) {
  console.log("  B. can't estimate: no build-mint call from inside Lit got HTTP 200.");
} else {
  console.log("  (run again with --slug <drop> to include OpenSea's part)");
}
console.log("For comparison: in the recent races, stages sold out within about 1 second.");
