// The approval page's server (Milestone 5, testnet).
//
// - Listens on 127.0.0.1 ONLY: no other computer can reach it, not even on the
//   same Wi-Fi. On a server (Milestone 7), Caddy takes HTTPS requests for the
//   page's public name and passes them on to it; links then use that name.
// - Each link carries a random one-time code. It works for 10 minutes, only
//   for one drop, and only one signature can ever be sent with it, right or
//   wrong. A new link, or new limits, cancels the old one.
// - The code sits after the # in the link, so browsers never put it in a
//   request line. Only its SHA-256 hash is kept, in memory.
// - A signature is saved only if it passes the same check the guard makes:
//   typed data, domain version 2, signed by the WL wallet.
// - Requests must name the page's exact host and come from this page, which stops
//   other websites open in your browser from talking to it.

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { APPROVAL_TYPES_V2, approvalDomainV2 } from "./guard-v2.mjs";

export const APPROVAL_HOST = "127.0.0.1";
export const APPROVAL_PORT = 8787;
export const CODE_TTL_MS = 10 * 60 * 1000;
export const APPROVAL_PAGE = fileURLToPath(new URL("../tools/approve.html", import.meta.url));
const MAX_BODY = 4096;
const GONE = "This link has expired or was already used. Send the bot /approve with your drop number for a new one.";

const hash = (code) => createHash("sha256").update(code).digest("hex");

// What the wallet signs. uint256 values stay strings, so nothing is rounded.
export function approvalTypedData(chainId, approval) {
  return {
    domain: approvalDomainV2(chainId),
    primaryType: "MintApproval",
    types: {
      EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }],
      ...APPROVAL_TYPES_V2,
    },
    message: approval,
  };
}

// The same check as the guard's checkOwnerSignature.
export function isOwnerSignature(chainId, approval, signature, wallet) {
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) return false;
  try {
    return ethers.utils.verifyTypedData(approvalDomainV2(chainId), APPROVAL_TYPES_V2, approval, signature) === wallet;
  } catch {
    return false;
  }
}

export function pageHeaders(page) {
  const scripts = [...page.matchAll(/<script id="[a-z]+">([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash("sha256").update(m[1], "utf8").digest("base64")}'`);
  if (scripts.length !== 2) throw new Error(`expected 2 scripts in the approval page, found ${scripts.length}`);
  return {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": `default-src 'none'; script-src ${scripts.join(" ")}; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
  };
}
// On a public name: browsers must never fall back to plain HTTP.
const HTTPS_ONLY = { "strict-transport-security": "max-age=31536000" };
const COMMON = { "cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer", "cross-origin-resource-policy": "same-origin" };

// save(request, signature) stores a good approval and returns false if the
// drop changed meanwhile. It is called at most once per code.
// publicUrl: the page's https:// address on a server, or null for this computer only.
export function createApprovalServer({ save, now = Date.now, port = APPROVAL_PORT, publicUrl = null }) {
  const page = readFileSync(APPROVAL_PAGE, "utf8");
  const headers = pageHeaders(page);
  const open = new Map(); // code hash -> { request, expiresAt }
  let boundPort = port;
  const origin = () => publicUrl || `http://${APPROVAL_HOST}:${boundPort}`;
  const common = publicUrl ? { ...COMMON, ...HTTPS_ONLY } : COMMON;

  const cancel = (telegramId, dropId) => {
    for (const [h, e] of open) if (e.request.telegramId === telegramId && e.request.dropId === dropId) open.delete(h);
  };
  const find = (code) => {
    if (typeof code !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(code)) return null;
    const h = hash(code);
    const e = open.get(h);
    if (!e) return null;
    if (now() >= e.expiresAt) { open.delete(h); return null; }
    return { h, request: e.request };
  };

  // Returns [status, body] for the page's two calls.
  function api(path, body) {
    const entry = find(body.code);
    if (!entry) return [410, { error: GONE }];
    const q = entry.request;
    if (path === "/api/approval") return [200, { wallet: q.wallet, name: q.name, quantity: q.quantity, typedData: approvalTypedData(q.chainId, q.approval) }];
    open.delete(entry.h); // one use, right or wrong
    if (!isOwnerSignature(q.chainId, q.approval, body.signature, q.wallet)) return [400, { error: "That isn't your WL wallet's signature for this approval. Nothing was saved. Ask the bot for a new link." }];
    if (!save(q, body.signature)) return [409, { error: "This drop changed while you were signing. Nothing was saved. Check it in Telegram." }];
    return [200, { ok: true }];
  }

  async function handle(req, res) {
    const send = (status, body, extra) => {
      res.writeHead(status, { ...common, ...(extra || { "content-type": "application/json" }) });
      res.end(extra ? body : JSON.stringify(body));
    };
    if (req.headers.host !== new URL(origin()).host) return send(403, { error: "wrong host" });
    if (req.method === "GET" && req.url === "/approve") return send(200, page, headers);
    if (req.method !== "POST" || (req.url !== "/api/approval" && req.url !== "/api/sign")) return send(404, { error: "not found" });
    if (req.headers.origin !== origin() || req.headers["content-type"] !== "application/json") return send(403, { error: "wrong origin" });
    let text = "";
    for await (const chunk of req) {
      text += chunk;
      if (text.length > MAX_BODY) { res.setHeader("connection", "close"); return send(413, { error: "too big" }); }
    }
    let body;
    try { body = JSON.parse(text); } catch { body = null; }
    if (!body || typeof body !== "object") return send(400, { error: "bad request" });
    return send(...api(req.url, body));
  }

  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, (req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500, common); res.end(); });
  });

  server.maxConnections = 200;

  return {
    cancel,
    // request: { telegramId, dropId, chainId, wallet, name, quantity, approval }
    link(request) {
      cancel(request.telegramId, request.dropId);
      const code = randomBytes(32).toString("base64url");
      open.set(hash(code), { request, expiresAt: now() + CODE_TTL_MS });
      return `${origin()}/approve#${code}`;
    },
    start: () => new Promise((resolve, reject) => {
      server.once("error", (err) => reject(err.code === "EADDRINUSE" ? new Error(`Port ${port} on this computer is already in use. Is the bot already running in another window?`) : err));
      server.listen(port, APPROVAL_HOST, () => { boundPort = server.address().port; resolve(server.address()); });
    }),
    stop: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
