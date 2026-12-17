// Adds a Lit Action's CID to a group through Lit's API, instead of the
// Dashboard (the Dashboard only shows the first 20 actions, see Lit's advice).
//
// Usage: npm run lit:add-action -- lit-actions/clocktest.js
//        npm run lit:add-action -- QmXXXX...                  (a CID)
//        npm run lit:add-action -- lit-actions/clocktest.js --name "clocktest v4" --description "..."
//        --group <name>   (default: mint-guard-probe)
//
// What it does:
//   1. works out the CID (from the file, with Lit's own CID tool) or checks the CID you gave;
//   2. asks for your Lit ACCOUNT key at a hidden prompt. The key is not shown,
//      not saved anywhere and not in your shell history. It is only sent to
//      api2.chipotle.litprotocol.com, in the X-Api-Key header;
//   3. finds the group by name and shows the actions already in it;
//   4. asks you to confirm, then adds the CID to the group (a billed call,
//      $0.01; with --name, registering the name is one more $0.01 call);
//   5. lists the group's actions again so you can see it there.
//
// It never adds the "all actions" wildcard: it only accepts a real CID.

import { createInterface } from "node:readline/promises";
import { existsSync } from "node:fs";
import { ethers } from "ethers";
import { LIT_API_BASE, getActionCid } from "../src/lit.mjs";
import { readActionCode } from "../src/load-action.mjs";

// Problems are shown in plain words, with no stack trace.
process.on("uncaughtException", (err) => {
  console.error(`\n${err.message}`);
  process.exit(1);
});

const CID_PATTERN = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/;
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.indexOf(name) !== -1 ? args[args.indexOf(name) + 1] : fallback);
const groupName = opt("--group", "mint-guard-probe");
const actionName = opt("--name", null);
const actionDescription = opt("--description", "");
const optionValues = new Set(["--group", "--name", "--description"].map((n) => opt(n, null)).filter(Boolean));
const input = args.find((a) => !a.startsWith("--") && !optionValues.has(a));
if (!input) throw new Error("Give a Lit Action file or a CID, for example: npm run lit:add-action -- lit-actions/clocktest.js");

// 1. The CID.
let cid;
if (CID_PATTERN.test(input)) {
  cid = input;
  console.log(`CID: ${cid}`);
} else if (existsSync(input)) {
  cid = await getActionCid(readActionCode(input));
  console.log(`File: ${input}`);
  console.log(`CID:  ${cid} (from Lit's CID tool, for the file exactly as it is now)`);
} else {
  throw new Error(`"${input}" is not a CID (Qm... , 46 characters) or a file that exists.`);
}
if (!CID_PATTERN.test(cid)) throw new Error(`Lit returned something that isn't a CID: ${cid}`);

// The contracts store keccak256 of the CID. Lit's docs don't say of which
// bytes, so we check both likely forms when looking for it in the group.
const cidHashes = [
  ethers.utils.keccak256(ethers.utils.toUtf8Bytes(cid)),
  ethers.utils.keccak256(ethers.utils.base58.decode(cid)),
].map((h) => h.toLowerCase());

// 2. The account key, at a hidden prompt.
const accountKey = (await askHidden(`\nPaste your Lit ACCOUNT key and press Enter (nothing will show): `)).trim();
if (!accountKey) throw new Error("No key entered. Nothing was changed.");
console.log(`(received ${accountKey.length} characters)`);

// 3. Find the group and show what is in it now.
const groups = await listAll("list_groups");
const matches = groups.filter((g) => groupNameOf(g) === groupName);
if (matches.length !== 1) {
  const names = groups.map((g) => `"${groupNameOf(g)}" (id ${groupIdOf(g)})`).join(", ") || "none";
  throw new Error(`Expected exactly one group named "${groupName}", found ${matches.length}. Groups on this account: ${names}. Nothing was changed.`);
}
const groupId = Number(groupIdOf(matches[0]));
if (!Number.isSafeInteger(groupId) || groupId <= 0) throw new Error(`Unexpected group id: ${groupIdOf(matches[0])}. Nothing was changed.`);
console.log(`\nGroup "${groupName}" has id ${groupId}. Actions in it now:`);
const before = await listAll("list_actions", { group_id: groupId });
printActions(before);

if (before.some(isOurs)) {
  console.log(`\nThis CID is already in "${groupName}". Nothing to do.`);
  process.exit(0);
}

// 4. Confirm, then add.
const confirm = await ask(`\nAdd ${cid} to "${groupName}" (id ${groupId})? This is a billed call ($0.01${actionName ? ", plus $0.01 to register the name" : ""}). Type yes to continue: `);
if (confirm.trim().toLowerCase() !== "yes") {
  console.log("Not changed.");
  process.exit(0);
}
if (actionName) {
  const r = await lit("POST", "add_action", { action_ipfs_cid: cid, name: actionName, description: actionDescription });
  console.log(r.ok ? `Registered the name "${actionName}".` : `Registering the name didn't work (HTTP ${r.status}: ${r.text.slice(0, 200)}). Carrying on: the name is optional.`);
}
const added = await lit("POST", "add_action_to_group", { group_id: groupId, action_ipfs_cid: cid });
if (!added.ok) throw new Error(`Lit refused to add it (HTTP ${added.status}): ${added.text.slice(0, 300)}`);
console.log(`Lit answered: ${added.text.slice(0, 200)}`);

// 5. Show the group again.
console.log(`\nActions in "${groupName}" now:`);
const after = await listAll("list_actions", { group_id: groupId });
printActions(after);
console.log(after.some(isOurs)
  ? `\nConfirmed: ${cid} is in "${groupName}". Wait a minute or two before running it (Lit's permissions take a moment).`
  : `\nThe list doesn't show it yet (the list may lag, or Lit stores the hash differently from what this script checks). Wait a minute and run the same command again: it will say "already in" if it's there.`);

// ---- helpers ----------------------------------------------------------------

// One call to Lit's management API with the account key. Errors never include the key.
async function lit(method, path, body, query) {
  const url = new URL(`${LIT_API_BASE}/${path}`);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, String(v));
  const res = await fetch(url, {
    method,
    headers: { "X-Api-Key": accountKey, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = (await res.text()).split(accountKey).join("[key]");
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, text, json };
}

// Reads every page of a list endpoint (100 per page, at most 10 pages).
async function listAll(path, query = {}) {
  const items = [];
  for (let page = 0; page < 10; page++) {
    const r = await lit("GET", path, null, { ...query, page_number: page, page_size: 100 });
    // Listing the groups is the first use of the key. For a key it doesn't know,
    // Lit answers 401, 403, or 500 with "execution reverted".
    const unknownKey = r.status === 401 || r.status === 403 || (path === "list_groups" && r.status === 500 && /execution reverted/i.test(r.text));
    if (unknownKey) throw new Error(`Lit refused that key (HTTP ${r.status}). Check it's the ACCOUNT key, not a usage key or a key for something else, and paste it once. Nothing was changed.`);
    if (!r.ok) throw new Error(`Lit's ${path} answered HTTP ${r.status}: ${r.text.slice(0, 300)}`);
    const list = Array.isArray(r.json) ? r.json : r.json && Array.isArray(r.json.items) ? r.json.items : r.json && Object.values(r.json).find(Array.isArray);
    if (!Array.isArray(list)) throw new Error(`Unexpected answer from ${path}: ${r.text.slice(0, 300)}`);
    items.push(...list);
    if (list.length < 100) break;
  }
  return items;
}

function groupNameOf(g) {
  return g.name ?? g.group_name ?? g.groupName ?? null;
}
function groupIdOf(g) {
  return g.id ?? g.group_id ?? g.groupId ?? null;
}
function hashOf(a) {
  const h = typeof a === "string" ? a : a.hashed_cid ?? a.hashedCid ?? a.cid_hash ?? a.id ?? a.ipfs_id ?? null;
  return h == null ? null : String(h).toLowerCase();
}
function isOurs(a) {
  const h = hashOf(a);
  return h != null && (cidHashes.includes(h) || h === cid.toLowerCase());
}
function printActions(list) {
  if (!list.length) {
    console.log("  (none)");
    return;
  }
  for (const a of list) {
    const name = typeof a === "object" ? a.name || "(no name)" : "(no name)";
    console.log(`  - ${name}  ${hashOf(a) || JSON.stringify(a).slice(0, 120)}${isOurs(a) ? "   <- this CID" : ""}`);
  }
}

// A visible question (for "yes").
async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

// A hidden question: what you type or paste is not shown on screen.
function askHidden(question) {
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new Error("Run this in a normal terminal window: the hidden key prompt needs one.");
  process.stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") {
          cleanup();
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          reject(new Error("Cancelled. Nothing was changed."));
          return;
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}
