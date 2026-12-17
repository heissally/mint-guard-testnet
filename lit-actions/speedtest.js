// Mint Guard: speed test action (measurement only)
// ------------------------------------------------
// Purpose: measure, from INSIDE Lit, how long the steps of a "whitelist FCFS"
// mint would take if the whole thing ran inside Lit:
//   1. ask OpenSea's official API to build the mint (once the stage is open)
//   2. sign it with the action's own key
//   3. hand it to Robinhood Chain's sequencer
// It also reports roughly where Lit runs (Cloudflare's nearest data centre)
// and how far Lit's clock is from the chain's clock.
//
// v2: records every OpenSea answer in detail (HTTP status, error code, rate
// limit headers, Retry-After, and the start of any error body), and makes the
// build-mint call FIRST, so we can tell why OpenSea answered 429 in v1.
//
// It never signs anything that can be used: the only thing signed is a dummy
// transaction with a gas price of 0, which every node rejects, and it is not
// returned. It never sends a transaction. The OpenSea API key (optional) comes
// in js_params, is only used in the X-API-KEY header and is never returned.
//
// Every address it talks to is fixed here in CONFIG, so a caller can't point it
// anywhere else.

const CONFIG = {
  VERSION: "mint-guard-speedtest-v2",
  RPC_URL: "https://rpc.mainnet.chain.robinhood.com",
  SEQUENCER_URL: "https://sequencer.mainnet.chain.robinhood.com",
  OPENSEA_API: "https://api.opensea.io/api/v2",
  TRACE_URL: "https://www.cloudflare.com/cdn-cgi/trace",
  SAMPLES: 5,
  CLOCK_SAMPLES: 6,
  CLOCK_GAP_MS: 170,
};

// LIT: this runs inside Lit's TEE; every timing below is measured from there.
async function main(params) {
  const p = params && typeof params === "object" ? params : {};
  const out = { version: CONFIG.VERSION };

  const hasOpensea =
    typeof p.openseaApiKey === "string" && /^[A-Za-z0-9_-]{8,200}$/.test(p.openseaApiKey) &&
    typeof p.slug === "string" && /^[a-z0-9_-]{1,100}$/.test(p.slug) &&
    typeof p.minter === "string" && ethers.utils.isAddress(p.minter);
  if (hasOpensea) {
    // Build-mint first: it is the first OpenSea call this run makes.
    out.openseaBuildMint = await opensea(p.openseaApiKey, "POST", `/drops/${p.slug}/mint`, {
      minter: p.minter, quantity: 1, skip_balance_check: true,
    });
    out.openseaGetDrop = [];
    for (let i = 0; i < 3; i++) out.openseaGetDrop.push(await opensea(p.openseaApiKey, "GET", `/drops/${p.slug}`));
  } else {
    out.opensea = "skipped (no valid openseaApiKey, slug and minter in js_params)";
  }

  out.location = await where();
  out.rpc = await timeMany(() => rpc(CONFIG.RPC_URL, "eth_blockNumber"), CONFIG.SAMPLES);
  out.sequencer = await timeMany(() => rpc(CONFIG.SEQUENCER_URL, "eth_chainId"), CONFIG.SAMPLES);
  out.clock = await clockCheck();
  out.signing = await signTiming();
  return out;
}

// Which Cloudflare data centre answers us: a rough clue to where Lit runs.
async function where() {
  try {
    const text = await (await fetch(CONFIG.TRACE_URL)).text();
    const colo = /colo=([A-Z]+)/.exec(text);
    const loc = /loc=([A-Z]+)/.exec(text);
    return { colo: colo ? colo[1] : "?", country: loc ? loc[1] : "?" };
  } catch (err) {
    return { error: short(err) };
  }
}

// Runs fn `n` times in a row and records how long each took, in ms.
// The first call to a host includes setting up the connection.
async function timeMany(fn, n) {
  const ms = [];
  let last = null;
  for (let i = 0; i < n; i++) {
    const t = Date.now();
    try {
      last = await fn();
    } catch (err) {
      last = { error: short(err) };
    }
    ms.push(Date.now() - t);
  }
  return { ms, last };
}

async function rpc(url, method, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params || [] }),
  });
  const body = await res.json().catch(() => null);
  return { http: res.status, result: body && body.result, error: body && body.error ? short(body.error.message) : undefined };
}

// One OpenSea call, timed. Returns the status, OpenSea's error code, the rate
// limit headers and, for errors, the start of the body (so we can see whether
// the answer came from OpenSea or from a firewall in front of it). The key is
// blanked out of anything returned, just in case.
async function opensea(key, method, path, body) {
  const t = Date.now();
  try {
    const res = await fetch(CONFIG.OPENSEA_API + path, {
      method,
      headers: Object.assign({ accept: "application/json", "X-API-KEY": key }, body ? { "content-type": "application/json" } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const ms = Date.now() - t;
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (err) {
      json = null;
    }
    const h = (name) => res.headers.get(name);
    const r = {
      http: res.status,
      ms,
      code: (json && json.code) || null,
      rateLimit: { limit: h("x-ratelimit-limit"), remaining: h("x-ratelimit-remaining"), reset: h("x-ratelimit-reset") },
    };
    if (res.status === 200 && json) {
      r.stage_type = json.stage_type || (json.active_stage && json.active_stage.stage_type) || null;
    } else {
      r.retryAfter = h("retry-after");
      r.contentType = h("content-type");
      r.server = h("server");
      r.bodyStart = text.split(key).join("[key]").slice(0, 200).replace(/\s+/g, " ");
    }
    return r;
  } catch (err) {
    return { error: short(err), ms: Date.now() - t };
  }
}

// How far Lit's clock is ahead of the chain. Block timestamps are whole
// seconds, so each sample is (offset + 0..1 s + the block's age). Taking the
// smallest of samples spread over about a second gives the best estimate.
async function clockCheck() {
  const diffs = [];
  for (let i = 0; i < CONFIG.CLOCK_SAMPLES; i++) {
    try {
      const before = Date.now();
      const r = await rpc(CONFIG.RPC_URL, "eth_getBlockByNumber", ["latest", false]);
      const after = Date.now();
      diffs.push((before + after) / 2000 - parseInt(r.result.timestamp, 16));
    } catch (err) {
      // skip this sample
    }
    if (typeof setTimeout === "function") await new Promise((resolve) => setTimeout(resolve, CONFIG.CLOCK_GAP_MS));
  }
  if (!diffs.length) return { error: "no clock samples" };
  return { samples: diffs.map((d) => Math.round(d * 1000) / 1000), smallest: Math.min.apply(null, diffs) };
}

// How long it takes to get the action's own key and sign a transaction.
// LIT: the key is derived inside the TEE from this file's CID. It is not returned.
async function signTiming() {
  try {
    const t0 = Date.now();
    const wallet = new ethers.Wallet(await Lit.Actions.getLitActionPrivateKey());
    const t1 = Date.now();
    // Gas price 0: no node will accept this, so it is useless outside this test.
    await wallet.signTransaction({
      type: 2, chainId: 4663, nonce: 0, to: wallet.address, value: 0, data: "0x",
      gasLimit: 21000, maxFeePerGas: 0, maxPriorityFeePerGas: 0,
    });
    const t2 = Date.now();
    return { getKeyMs: t1 - t0, signMs: t2 - t1, actionWallet: wallet.address };
  } catch (err) {
    return { error: "signing test failed" };
  }
}

function short(err) {
  const m = err && err.message ? err.message : String(err);
  return m.slice(0, 120);
}
