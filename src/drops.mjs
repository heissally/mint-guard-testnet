// The drops each user added, in data/drops.db (SQLite, built into Node; no
// extra package). data/ is git-ignored. No key, key blob or token goes in here.
//
// A drop moves: draft -> limits -> awaiting_approval -> approved. New limits
// take it back to "limits" until it is approved. It can be cancelled at any
// point, which also erases its approval and signature.
//
// An approved drop gets at most ONE row in "mints", ever: that row is the claim
// to mint it, so a crash, a restart or a second bot can never start it twice.
// Once the row exists the drop can't be cancelled.
//   running -> minted | failed | unclear      (a guard run)
//   missed                                    (the stage ended without one)
// Every read and write by a user names the Telegram user, so nobody reaches another
// user's drops.

import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DROPS_PATH = "data/drops.db";
export const MAX_OPEN_DROPS = 20;

const SCHEMA = `
CREATE TABLE drops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT NOT NULL,
  chain_id INTEGER NOT NULL,
  wallet TEXT NOT NULL,
  guard TEXT NOT NULL,
  nft_contract TEXT NOT NULL,
  drop_slug TEXT NOT NULL,
  name TEXT NOT NULL,
  stages TEXT NOT NULL,
  stage TEXT,
  quantity INTEGER,
  approval_quantity INTEGER,
  max_price_wei TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft','limits','awaiting_approval','approved','cancelled')),
  created_s INTEGER NOT NULL
) STRICT;
CREATE INDEX drops_by_user ON drops (telegram_id, status);
PRAGMA user_version = 1;`;
// Version 2: the approval the WL wallet signed, and its signature.
const TO_V2 = `
ALTER TABLE drops ADD COLUMN approval TEXT;
ALTER TABLE drops ADD COLUMN signature TEXT;
PRAGMA user_version = 2;`;

// Version 3 (Milestone 6): what happened to each approved drop.
const TO_V3 = `
ALTER TABLE drops ADD COLUMN reminded_s INTEGER;
ALTER TABLE drops ADD COLUMN asked_s INTEGER;
CREATE TABLE mints (
  drop_id INTEGER PRIMARY KEY REFERENCES drops (id),
  wallet TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running','minted','failed','unclear','missed')),
  started_s INTEGER NOT NULL,
  from_block INTEGER,
  result TEXT
) STRICT;
CREATE UNIQUE INDEX one_running_mint_per_wallet ON mints (wallet) WHERE state = 'running';
PRAGMA user_version = 3;`;

export function openDrops(path = DROPS_PATH) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  if (path !== ":memory:") chmodSync(path, 0o600);
  db.exec("PRAGMA secure_delete = ON;"); // erased signatures are overwritten, not just unlinked
  db.exec("PRAGMA busy_timeout = 3000;");
  const version = db.prepare("PRAGMA user_version").get().user_version;
  if (version === 0) db.exec(`BEGIN;${SCHEMA}${TO_V2}${TO_V3}COMMIT;`);
  else if (version === 1) db.exec(`BEGIN;${TO_V2}${TO_V3}COMMIT;`);
  else if (version === 2) db.exec(`BEGIN;${TO_V3}COMMIT;`);
  else if (version !== 3) throw new Error(`${path} was made by a different version of Mint Guard (schema ${version}).`);

  const row = (r) => r && {
    id: r.id, telegramId: r.telegram_id, chainId: r.chain_id, wallet: r.wallet, guard: r.guard, nftContract: r.nft_contract,
    dropSlug: r.drop_slug, name: r.name, stages: JSON.parse(r.stages), stage: r.stage ? JSON.parse(r.stage) : null,
    quantity: r.quantity, approvalQuantity: r.approval_quantity, maxPriceWei: r.max_price_wei, status: r.status, createdS: r.created_s,
    approval: r.approval ? JSON.parse(r.approval) : null, signature: r.signature,
    remindedS: r.reminded_s, askedS: r.asked_s,
    mint: r.m_state ? { state: r.m_state, startedS: r.m_started_s, fromBlock: r.m_from_block, ...JSON.parse(r.m_result || "{}") } : null,
  };
  const SELECT = "SELECT drops.*, m.state m_state, m.started_s m_started_s, m.from_block m_from_block, m.result m_result FROM drops LEFT JOIN mints m ON m.drop_id = drops.id";
  const get = (telegramId, id) => row(db.prepare(`${SELECT} WHERE telegram_id = ? AND id = ?`).get(telegramId, id)) || null;

  return {
    get,
    // Newest first, without the cancelled ones.
    list: (telegramId) => db.prepare(`${SELECT} WHERE telegram_id = ? AND status != 'cancelled' ORDER BY id DESC`).all(telegramId).map(row),
    // Open: neither cancelled nor finished.
    countOpen: (telegramId) => db.prepare("SELECT count(*) n FROM drops LEFT JOIN mints m ON m.drop_id = drops.id WHERE telegram_id = ? AND status != 'cancelled' AND (m.state IS NULL OR m.state = 'running')").get(telegramId).n,
    add(telegramId, { chainId, wallet, guard }, drop, nowS) {
      const r = db.prepare("INSERT INTO drops (telegram_id, chain_id, wallet, guard, nft_contract, drop_slug, name, stages, status, created_s) VALUES (?,?,?,?,?,?,?,?,'draft',?)")
        .run(telegramId, chainId, wallet, guard, drop.nftContract, drop.dropSlug, drop.name, JSON.stringify(drop.stages), nowS);
      return get(telegramId, Number(r.lastInsertRowid));
    },
    // Limits can be changed until the drop is approved.
    setLimits(telegramId, id, { stage, quantity, approvalQuantity, maxPriceWei }) {
      const r = db.prepare("UPDATE drops SET stage = ?, quantity = ?, approval_quantity = ?, max_price_wei = ?, status = 'limits' WHERE telegram_id = ? AND id = ? AND status IN ('draft','limits','awaiting_approval')")
        .run(JSON.stringify(stage), quantity, approvalQuantity, maxPriceWei, telegramId, id);
      return Number(r.changes) === 1;
    },
    confirm(telegramId, id) {
      const r = db.prepare("UPDATE drops SET status = 'awaiting_approval' WHERE telegram_id = ? AND id = ? AND status = 'limits'").run(telegramId, id);
      return Number(r.changes) === 1;
    },
    // Saves the signed approval, only if the drop still has the limits that were signed.
    approve(telegramId, id, approval, signature) {
      const r = db.prepare("UPDATE drops SET status = 'approved', approval = ?, signature = ? WHERE telegram_id = ? AND id = ? AND status = 'awaiting_approval' AND guard = ? AND nft_contract = ? AND approval_quantity = ? AND max_price_wei = ?")
        .run(JSON.stringify(approval), signature, telegramId, id, approval.guard, approval.nftContract, Number(approval.quantity), approval.maxPricePerNftWei);
      return Number(r.changes) === 1;
    },
    cancel(telegramId, id) {
      const r = db.prepare("UPDATE drops SET status = 'cancelled', approval = NULL, signature = NULL WHERE telegram_id = ? AND id = ? AND status != 'cancelled' AND NOT EXISTS (SELECT 1 FROM mints WHERE drop_id = drops.id)").run(telegramId, id);
      return Number(r.changes) === 1;
    },

    // ---- minting (src/minter.mjs) ----
    waiting: () => db.prepare(`${SELECT} WHERE status = 'approved' AND m.state IS NULL ORDER BY id`).all().map(row),
    running: () => db.prepare(`${SELECT} WHERE m.state = 'running' ORDER BY id`).all().map(row),
    markReminded: (id, nowS) => { db.prepare("UPDATE drops SET reminded_s = ? WHERE id = ?").run(nowS, id); },
    markAsked: (id, nowS) => { db.prepare("UPDATE drops SET asked_s = ? WHERE id = ?").run(nowS, id); },
    // The claim. False if the drop isn't approved, was ever started, or its
    // wallet has another mint running.
    startMint(id, nowS) {
      const r = db.prepare("INSERT OR IGNORE INTO mints (drop_id, wallet, state, started_s) SELECT id, wallet, 'running', ? FROM drops WHERE id = ? AND status = 'approved' AND signature IS NOT NULL").run(nowS, id);
      return Number(r.changes) === 1;
    },
    setFromBlock: (id, block) => { db.prepare("UPDATE mints SET from_block = ? WHERE drop_id = ?").run(block, id); },
    // Ends a run once. The signature is erased: no drop is ever run again.
    endMint(id, state, result) {
      const r = db.prepare("UPDATE mints SET state = ?, result = ? WHERE drop_id = ? AND state = 'running'").run(state, JSON.stringify(result), id);
      if (Number(r.changes) !== 1) return false;
      db.prepare("UPDATE drops SET signature = NULL WHERE id = ?").run(id);
      return true;
    },
    // More detail about a finished run, such as where it landed.
    addToResult(id, more) {
      const r = db.prepare("SELECT result FROM mints WHERE drop_id = ?").get(id);
      db.prepare("UPDATE mints SET result = ? WHERE drop_id = ?").run(JSON.stringify({ ...JSON.parse(r.result || "{}"), ...more }), id);
    },
    missMint(id, nowS) {
      const r = db.prepare("INSERT OR IGNORE INTO mints (drop_id, wallet, state, started_s, result) SELECT id, wallet, 'missed', ?, '{}' FROM drops WHERE id = ? AND status = 'approved'").run(nowS, id);
      if (Number(r.changes) !== 1) return false;
      db.prepare("UPDATE drops SET signature = NULL WHERE id = ?").run(id);
      return true;
    },
    finished: () => db.prepare(`${SELECT} WHERE m.state IN ('minted','failed','unclear') ORDER BY m.started_s`).all().map(row),
    close: () => db.close(),
  };
}
