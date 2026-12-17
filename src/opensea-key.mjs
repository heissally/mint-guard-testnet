// OpenSea API keys: make a free "instant" key, check a saved key, and warn
// before it expires. Official API only (docs.opensea.io/reference/api-keys).
//
// We need an API key, not a "scoped token": OpenSea's docs say the calls we
// use (read drops, build a mint) take only an API key. A scoped token is an
// extra, for acting as your wallet's account, and we never need that.
//
// The bot never makes keys. OpenSea's terms (section 7.1) forbid making
// several keys to get around its limits, so a person always asks for one.

import { OPENSEA_API } from "./opensea.mjs";

export const KEY_ENV = "OPENSEA_API_KEY";
const HOUR = 3600_000;
export const WARN_BEFORE_MS = 24 * HOUR;

// A problem to show in plain words, with no stack trace.
export class KeyProblem extends Error {
  constructor(message, retryAfterS = null) {
    super(message);
    this.retryAfterS = retryAfterS;
  }
}

// Retry-After is a number of seconds or a date.
export function retryAfterSeconds(value, nowMs = Date.now()) {
  if (!value) return null;
  if (/^[0-9]{1,9}$/.test(value.trim())) return Number(value);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - nowMs) / 1000));
}

export function waitText(s) {
  if (s < 90) return `${s} seconds`;
  if (s < 5400) return `${Math.ceil(s / 60)} minutes`;
  return `${Math.ceil(s / 360) / 10} hours`;
}

// Could this be an API key? A wallet's private key (64 hex characters) is
// turned away here, so one pasted by mistake is never sent to OpenSea.
export const isApiKeyShape = (s) => /^[A-Za-z0-9_-]{16,200}$/.test(s) && !/^(0x)?[0-9a-fA-F]{64}$/.test(s);

async function call(path, init) {
  try {
    return await fetch(`${OPENSEA_API}${path}`, { ...init, signal: AbortSignal.timeout(20000) });
  } catch {
    throw new KeyProblem("Couldn't reach OpenSea. Check your connection and try again.");
  }
}

export async function createInstantKey() {
  const res = await call("/auth/keys", { method: "POST", headers: { accept: "application/json" } });
  if (res.status === 429) {
    const s = retryAfterSeconds(res.headers.get("retry-after"));
    throw new KeyProblem(`OpenSea is limiting new keys right now (HTTP 429). ${s === null ? "It didn't say how long to wait; leave it for a few hours." : `OpenSea says to wait ${waitText(s)}.`}`, s);
  }
  if (!res.ok) throw new KeyProblem(`OpenSea didn't make a key (HTTP ${res.status}).`);
  const body = await res.json().catch(() => null);
  if (!body || typeof body.api_key !== "string" || !isApiKeyShape(body.api_key)) throw new KeyProblem("OpenSea's answer had no usable key in it.");
  return { key: body.api_key, expiresAt: body.expires_at || null, rateLimits: body.rate_limits || {} };
}

// Describes a key without showing any of it, to help find a bad copy.
export function describeKey(key) {
  const kind = /^[0-9a-f]+$/i.test(key) ? `only 0-9 and a-f, ${/[A-F]/.test(key) ? (/[a-f]/.test(key) ? "mixed capitals and small letters" : "in CAPITALS") : "in small letters"}` : /^[0-9a-f-]+$/i.test(key) ? "0-9, a-f and dashes" : "letters, digits or _ -";
  return `${key.length} characters, ${kind}`;
}
export const isPastedTwice = (s) => s.length >= 32 && s.length % 2 === 0 && s.slice(0, s.length / 2) === s.slice(s.length / 2);

// OpenSea's own reason, as short plain text and never with the key in it.
function reasonFrom(body, key) {
  const r = body && Array.isArray(body.errors) && typeof body.errors[0] === "string" ? body.errors[0] : "";
  return r.includes(key) ? null : r.replace(/[^\x20-\x7e]/g, "").slice(0, 120) || null;
}

// The same key in the other letter case, or null. OpenSea's page shows keys in
// capitals, so a key copied by selecting the text may have the wrong case.
export function otherCase(key) {
  if (!/^[0-9a-fA-F]+$/.test(key)) return null;
  const other = /[A-F]/.test(key) ? key.toLowerCase() : key.toUpperCase();
  return other === key ? null : other;
}

// Checks a new key, as pasted and in the other letter case, and tries again for
// about a minute if OpenSea refuses both: a key made seconds ago may not be
// active yet (OpenSea's docs don't say). Returns keyInfo's answer plus the key
// that worked.
export async function checkNewKey(key, { info = keyInfo, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onRetry = () => {} } = {}) {
  for (let left = 3; ; left--) {
    const i = await info(key);
    if (i.valid) return { ...i, key };
    const other = otherCase(key);
    const j = other ? await info(other) : i;
    if (j.valid) return { ...j, key: other };
    if (left === 0) return i;
    onRetry(i.reason, left);
    await sleep(20_000);
  }
}

// OpenSea's network can answer from a stored copy without looking at the key
// at all, so such an answer says nothing about the key.
const fromCache = (res) => /^(HIT|STALE|UPDATING|REVALIDATED)$/i.test(res.headers.get("cf-cache-status") || "");

// Read-only. Asks OpenSea's own "Get API key info" first. If that refuses the
// key, asks for one drop too, which is what we need the key for: either answer
// is enough. (Never test a key on /collections or /chains: those are public
// cached pages that answer 200 to any key.) { valid: false } only if both say
// 401; a 403 or a fault isn't proof that the key is bad.
export async function keyInfo(key) {
  const res = await call("/auth/keys/info", { headers: { accept: "application/json", "X-API-KEY": key } });
  if (res.status === 401) {
    const reason = reasonFrom(await res.json().catch(() => null), key);
    const drops = await call("/drops?type=upcoming&limit=1", { headers: { accept: "application/json", "X-API-KEY": key } });
    if (drops.status === 200 && !fromCache(drops)) return { valid: true, expiresAt: null, rateLimits: {} };
    if (drops.status !== 401) throw new KeyProblem(`OpenSea couldn't check the key (HTTP ${drops.status} on the second check). Try again later.`, retryAfterSeconds(drops.headers.get("retry-after")));
    return { valid: false, reason, ref: drops.headers.get("cf-ray") };
  }
  if (!res.ok) throw new KeyProblem(`OpenSea couldn't check the key (HTTP ${res.status}). Try again later.`, retryAfterSeconds(res.headers.get("retry-after")));
  const body = await res.json().catch(() => null);
  if (!body || typeof body !== "object") throw new KeyProblem("OpenSea's answer about the key was malformed.");
  return { valid: true, expiresAt: body.expires_at || null, rateLimits: body.rate_limits || {} };
}

// Read-only. Reads real Robinhood Chain drops with the key, the way the bot will
// on mainnet. The list only supplies names to ask for (it may be a stored copy);
// what counts is reading one drop, where OpenSea checks the key. Returns that
// drop, or null if every answer was a stored copy or there were no drops.
export async function readRealDrop(key) {
  const headers = { accept: "application/json", "X-API-KEY": key };
  const get = async (path) => {
    const res = await call(path, { headers });
    if (res.status === 401) throw new KeyProblem("OpenSea refused the key when asked for real drops (HTTP 401).");
    if (!res.ok) throw new KeyProblem(`OpenSea couldn't show its drops (HTTP ${res.status}). Try again later.`, retryAfterSeconds(res.headers.get("retry-after")));
    const body = await res.json().catch(() => null);
    if (!body || typeof body !== "object") throw new KeyProblem("OpenSea's answer about its drops was malformed.");
    return { body, cached: fromCache(res) };
  };
  const { body: list } = await get("/drops?type=recently_minted&chains=robinhood&limit=50");
  const slugs = (Array.isArray(list.drops) ? list.drops : []).filter((d) => d && d.chain === "robinhood" && typeof d.collection_slug === "string").map((d) => d.collection_slug);
  for (const slug of slugs.slice(0, 3)) {
    const { body: d, cached } = await get(`/drops/${encodeURIComponent(slug)}`);
    if (!cached && d.chain === "robinhood") return { name: String(d.collection_name || slug).replace(/[^\x20-\x7e]/g, "").slice(0, 60), chain: "robinhood", contract: /^0x[0-9a-f]{40}$/i.test(d.contract_address) ? d.contract_address : "not given", stages: Array.isArray(d.stages) ? d.stages.length : 0, minting: d.is_minting === true };
  }
  return null;
}

// The bot calls tick() often; it contacts OpenSea at most every 6 hours, and
// again when the key enters its last 24 hours. It warns at most once a day.
// read() gets the key from .env each time, so a new one is picked up by itself.
export function createKeyWatch({ read, notify, info = keyInfo, now = Date.now }) {
  let nextAt = 0;
  let warnedAt = -Infinity;
  let busy = false;
  return {
    async tick() {
      if (busy || now() < nextAt) return;
      busy = true;
      nextAt = now() + 6 * HOUR;
      try {
        const key = read();
        if (!key) return;
        const i = await info(key);
        const leftMs = i.expiresAt ? Date.parse(i.expiresAt) - now() : Infinity;
        if (i.valid && !(leftMs <= WARN_BEFORE_MS)) {
          nextAt = Math.min(nextAt, now() + leftMs - WARN_BEFORE_MS);
          return;
        }
        if (now() - warnedAt < 24 * HOUR) return;
        warnedAt = now();
        const state = i.valid ? `expires ${new Date(i.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC` : "has expired or was revoked";
        await notify(`Your OpenSea API key ${state}. Create a new one at opensea.io/settings/developer, then save it with: npm run opensea:save-key`);
      } catch {
        nextAt = now() + HOUR; // couldn't check: try again later
      } finally {
        busy = false;
      }
    },
  };
}
