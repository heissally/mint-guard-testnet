// Mint Guard: clock test action (measurement only)
// ------------------------------------------------
// Purpose: Way B gets ONE build-mint call per stage, and a call that arrives
// before OpenSea thinks the stage is open (HTTP 409) locks the wallet out for
// minutes. So we need to know how the chain's and OpenSea's clocks compare
// with real time, measured from inside Lit.
//
// v4: Cloudflare's trace page only gives whole seconds ("ts=1797286512.000"),
// which made v1 to v3 wrong by up to a second. Every clock we can reach
// (Cloudflare, block timestamps, OpenSea's Date header) counts in whole
// seconds, but the MOMENT one of them ticks to the next second is a precise
// point in time. So this version finds that moment:
//   1. coarse pass: read the clock about every 100 ms until it ticks;
//   2. one second later, read it again, more often, only around where the
//      tick is due; repeat while that narrows it down.
// Lit's performance.now() measures the time in between (v3 showed it keeps
// good time over short spans).
//
// Each run finds Cloudflare's tick first (our "real time"), then the tick of
// ONE target, chosen with js_params.target: "chain" (latest block timestamp
// on the public RPC) or "opensea" (the Date header of a read-only call).
// Lit allows 50 web requests per run; limitedFetch stops at 48.
//
// It signs nothing and sends no transaction. The OpenSea API key (needed only
// for the "opensea" target) is only used in the X-API-KEY header of
// GET /auth/keys/info and is never returned.
//
// Every address it talks to is fixed here in CONFIG.

const CONFIG = {
  VERSION: "mint-guard-clocktest-v4",
  TRACE_URL: "https://www.cloudflare.com/cdn-cgi/trace",
  RPC_URL: "https://rpc.mainnet.chain.robinhood.com",
  OPENSEA_URL: "https://api.opensea.io/api/v2/auth/keys/info",
  MAX_REQUESTS: 48, // Lit's limit is 50 per run; keep 2 spare
  CLOUDFLARE_BUDGET: 26, // the target gets what is left (about 22)
  COARSE_SAMPLES: 12, // enough to cover a little over 1 second
  MAX_PASSES: 3,
  MARGIN_MS: 10, // read a little before and after the expected tick
  TIMER_LATE_MS: 12, // setTimeout wakes up ~10 ms late, so aim a bit early
  GOOD_ENOUGH_MS: 12, // stop narrowing once the window is this small
};

let requestsUsed = 0;

// LIT: this runs inside Lit's TEE.
async function main(params) {
  requestsUsed = 0;
  const p = params && typeof params === "object" ? params : {};
  const target = p.target === "opensea" ? "opensea" : "chain";
  const key = typeof p.openseaApiKey === "string" && /^[A-Za-z0-9_-]{8,200}$/.test(p.openseaApiKey) ? p.openseaApiKey : null;
  const out = { version: CONFIG.VERSION, target, hasPerformanceNow: hasPerf() };
  if (target === "opensea" && !key) {
    out.error = "the opensea target needs a valid openseaApiKey in js_params";
    return out;
  }

  // 1. Cloudflare's tick gives us real time: real = performance.now() + K.
  const cf = await findTick(readCloudflare, 90, CONFIG.CLOUDFLARE_BUDGET);
  out.cloudflare = describe(cf);
  if (!cf.best) {
    out.requestsUsed = requestsUsed;
    return out;
  }
  const K = cf.best.second * 1000 - (cf.best.from + cf.best.to) / 2;
  out.realTimePlusMinusMs = Math.round((cf.best.to - cf.best.from) / 2);

  // 2. The target's tick, in real time, relative to the start of that second.
  const read = target === "chain" ? readChain : () => readOpensea(key);
  const gap = target === "chain" ? 60 : 70;
  const t = await findTick(read, gap, CONFIG.MAX_REQUESTS - requestsUsed);
  out.targetTick = describe(t);
  if (t.best) {
    out.targetTick.fromMs = Math.round(t.best.from + K - t.best.second * 1000);
    out.targetTick.toMs = Math.round(t.best.to + K - t.best.second * 1000);
  }

  // 3. Lit's own clock against real time, now that we know real time.
  out.litDateNowAheadMs = Math.round(Date.now() - (perfNow() + K));
  out.requestsUsed = requestsUsed;
  return out;
}

// ---- reading the three clocks (each returns whole seconds) ------------------

async function readCloudflare() {
  const text = await (await limitedFetch(CONFIG.TRACE_URL)).text();
  const m = /ts=(\d+)/.exec(text);
  if (!m) throw new Error("no ts in Cloudflare trace");
  return parseInt(m[1], 10);
}

async function readChain() {
  const res = await limitedFetch(CONFIG.RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["latest", false] }),
  });
  const body = await res.json();
  return parseInt(body.result.timestamp, 16);
}

async function readOpensea(key) {
  const res = await limitedFetch(CONFIG.OPENSEA_URL, { headers: { accept: "application/json", "X-API-KEY": key } });
  await res.text();
  const date = res.headers.get("date");
  if (!date) throw new Error("no Date header");
  return Math.floor(Date.parse(date) / 1000);
}

// ---- finding the moment a whole-second clock ticks --------------------------

// Returns { best: { from, to, second } } where the clock moved to `second`
// somewhere between performance.now() values `from` and `to`.
async function findTick(read, coarseGapMs, budget) {
  const startUsed = requestsUsed;
  const left = () => budget - (requestsUsed - startUsed);
  const rtts = [];
  const sample = async () => {
    const p0 = perfNow();
    const sec = await read();
    const p1 = perfNow();
    rtts.push(p1 - p0);
    return { at: (p0 + p1) / 2, sec };
  };
  const result = { passes: 0, requests: 0 };

  try {
    // Coarse pass: about every coarseGapMs until the clock ticks.
    let prev = await sample();
    for (let i = 1; i < CONFIG.COARSE_SAMPLES && !result.best && left() > 0; i++) {
      await sleep(coarseGapMs);
      const s = await sample();
      if (s.sec === prev.sec + 1) result.best = { from: prev.at, to: s.at, second: s.sec };
      prev = s;
    }
    if (!result.best) {
      result.error = "no tick seen in the coarse pass";
      return finish();
    }
    result.coarseWidthMs = Math.round(result.best.to - result.best.from);

    // Narrowing passes: one second later, read more often around the tick.
    const goodEnough = Math.max(CONFIG.GOOD_ENOUGH_MS, 1.2 * median(rtts));
    while (result.passes < CONFIG.MAX_PASSES && result.best.to - result.best.from > goodEnough && left() >= 3) {
      const b = result.best;
      const from = b.from + 1000 - CONFIG.MARGIN_MS;
      const to = b.to + 1000 + CONFIG.MARGIN_MS;
      const spacing = Math.max(0, (to - from) / 6 - median(rtts));
      const wait = from - perfNow() - CONFIG.TIMER_LATE_MS;
      if (wait > 0) await sleep(wait);
      result.passes++;
      let last = null;
      let found = null;
      while (left() > 0) {
        const s = await sample();
        if (s.sec === b.second + 1) {
          if (last) found = { from: last.at, to: s.at, second: s.sec };
          break; // ticked (or had already ticked when we started)
        }
        if (s.sec !== b.second) break; // unexpected answer
        last = s;
        if (s.at > to) break; // no tick inside the window
        if (spacing > 0) await sleep(spacing);
      }
      if (!found || found.to - found.from >= b.to - b.from) break; // no better: keep what we have
      result.best = found;
    }
  } catch (err) {
    result.error = short(err);
  }
  return finish();

  function finish() {
    result.requests = requestsUsed - startUsed;
    result.medianRttMs = rtts.length ? Math.round(median(rtts)) : null;
    return result;
  }
}

function describe(r) {
  return {
    found: Boolean(r.best),
    widthMs: r.best ? Math.round(r.best.to - r.best.from) : null,
    coarseWidthMs: r.coarseWidthMs || null,
    passes: r.passes,
    requests: r.requests,
    medianRttMs: r.medianRttMs,
    error: r.error || null,
  };
}

// ---- small helpers ----------------------------------------------------------

function hasPerf() {
  return typeof performance === "object" && typeof performance.now === "function";
}
function perfNow() {
  return hasPerf() ? performance.now() : Date.now();
}

// LIT: Lit allows 50 web requests per run. Count them and stop at 48.
async function limitedFetch(url, init) {
  if (requestsUsed >= CONFIG.MAX_REQUESTS) throw new Error("request budget used up");
  requestsUsed++;
  return fetch(url, init);
}

function sleep(ms) {
  return typeof setTimeout === "function" ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

function short(err) {
  const m = err && err.message ? err.message : String(err);
  return m.slice(0, 120);
}
