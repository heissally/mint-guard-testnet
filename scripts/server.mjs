// Milestone 7: the bot's server, run from your own computer over ssh.
//
// Usage, in this order the first time:
//   npm run server -- setup --to me@203.0.113.7 --name my-name.duckdns.org
//                               prepares a fresh Debian 13 server (server/setup.sh)
//   npm run server -- copy      copies the last commit, never uncommitted files
//   npm run server -- secrets   asks for the server's Lit key, sends it with the bot's
//                               other settings, and the server encrypts them
//   npm run server -- move      moves the bot's data there; the bot here then refuses to start
//   npm run server -- start
// Later: status, restart, stop, copy (after a commit), secrets, and
//   npm run server -- back      brings the data back here (after stop)
//
// The server never gets a wallet key, the test owner's key, the Lit account key,
// the OpenSea key, .env or access to GitHub.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Resolver } from "node:dns/promises";
import { connect as dial } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ALLOWED_ENV, parseAllowedIds } from "../src/allowlist.mjs";
import { APPROVAL_HOST, APPROVAL_PORT } from "../src/approval-server.mjs";
import { NETWORKS } from "../src/chains.mjs";
import { DROPS_PATH, openDrops } from "../src/drops.mjs";
import { readEnvValues } from "../src/env-file.mjs";
import { guardV2Paths } from "../src/guard-v2-files.mjs";
import { askHidden, cleanPaste } from "../src/prompt.mjs";
import { whyNotNow } from "../src/quiet.mjs";
import { MOVED_PATH, REMOTE, checkServer, loadServer, saveServer, ssh } from "../src/server-link.mjs";
import { SERVER_SECRETS } from "../src/settings.mjs";
import { TOKEN_ENV, isBotTokenShape } from "../src/telegram.mjs";
import { USERS_PATH, loadUsers } from "../src/users.mjs";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const git = (...a) => execFileSync("git", a, { maxBuffer: 1 << 28 });
// macOS's tar adds its own hidden files unless told not to.
const tar = (a, o = {}) => execFileSync("tar", a, { maxBuffer: 1 << 28, env: { ...process.env, COPYFILE_DISABLE: "1" }, ...o });
const remote = async (verb, o) => ssh(loadServer().to, `${REMOTE} ${verb}`, o);

// Is the bot running on this computer? Its approval page answers if so.
const runningHere = () => new Promise((resolve) => {
  const s = dial({ host: APPROVAL_HOST, port: APPROVAL_PORT });
  s.once("connect", () => { s.destroy(); resolve(true); });
  s.once("error", () => resolve(false));
});

const serverHasData = async () => (await remote("has-data", { capture: true })).toString().trim() === "yes";

async function inTempFolder(fn) {
  const dir = mkdtempSync(join(tmpdir(), "mint-guard-")); // readable by you only
  try { return await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const commands = {
  async setup() {
    const s = checkServer({ to: opt("--to"), name: opt("--name") });
    // Let's Encrypt allows few failed tries, so check the name before asking it.
    const dns = new Resolver();
    dns.setServers(["1.1.1.1", "8.8.8.8"]);
    const v4 = await dns.resolve4(s.name).catch(() => []);
    const v6 = await dns.resolve6(s.name).catch(() => []);
    if (v4.length !== 1 || v4[0] !== s.ip) throw new Error(`${s.name} doesn't point at ${s.ip} yet (it points at ${v4.join(", ") || "nothing"}). Set its IP address at the name service, wait a few minutes and run this again.`);
    if (v6.length) throw new Error(`${s.name} also has an IPv6 address. Remove it at the name service: the certificate check would try it first.`);
    await ssh(s.to, `d=$(mktemp -d) && tar -xzf - -C "$d" && sudo bash "$d/server/setup.sh" ${s.name}; r=$?; rm -rf "$d"; exit $r`, { input: tar(["-czf", "-", "server"]) });
    saveServer(s);
    console.log("\nNext: npm run server -- copy");
  },

  async copy() {
    if (git("status", "--porcelain").length) throw new Error("There are uncommitted changes. Only a commit can be copied: commit first, then run this again.");
    const commit = git("rev-parse", "HEAD").toString().trim();
    await remote(`copy ${commit}`, { input: git("archive", "--format=tar.gz", commit) });
  },

  async secrets() {
    loadServer(); // before asking for anything
    const mine = readEnvValues([TOKEN_ENV, ALLOWED_ENV, "RPC_URL_TESTNET", "LIT_USAGE_KEY"]);
    if (!isBotTokenShape(mine[TOKEN_ENV])) throw new Error(`${TOKEN_ENV} in .env is missing or malformed.`);
    if (!parseAllowedIds(mine[ALLOWED_ENV]).length) throw new Error("Nobody is on the allowlist in .env.");
    const key = cleanPaste(await askHidden("Paste the server's OWN Lit usage key (hidden), then press Enter: "));
    if (!/^[\x21-\x7e]{20,300}$/.test(key) || /^(0x)?[0-9a-fA-F]{64}$/.test(key)) throw new Error("That doesn't look like a Lit usage key. Nothing was sent.");
    if (key === mine.LIT_USAGE_KEY) throw new Error("That's the key this computer uses. Make a new one for the server, so you can cancel it alone. Nothing was sent.");
    const values = { [TOKEN_ENV]: mine[TOKEN_ENV], LIT_USAGE_KEY: key, [ALLOWED_ENV]: mine[ALLOWED_ENV], RPC_URL_TESTNET: mine.RPC_URL_TESTNET || NETWORKS.testnet.defaultRpc };
    await remote("secrets", { input: SERVER_SECRETS.map((n) => `${n}=${values[n]}\n`).join("") });
  },

  async move() {
    if (existsSync(MOVED_PATH)) throw new Error("The bot was already moved to the server.");
    if (await runningHere()) throw new Error("The bot is still running on this computer. Stop it first: press Ctrl+C in its window and wait for \"Bot stopped.\"");
    const drops = openDrops();
    const why = whyNotNow(drops);
    drops.close();
    if (why) throw new Error(`Not now: ${why} Nothing was moved.`);
    if (await serverHasData()) throw new Error("The server already has bot data. Nothing was moved. Paste this back before going on.");
    const users = loadUsers();
    await inTempFolder(async (dir) => {
      mkdirSync(join(dir, "data"));
      mkdirSync(join(dir, "guards"));
      const db = new DatabaseSync(DROPS_PATH);
      db.prepare("VACUUM INTO ?").run(join(dir, DROPS_PATH)); // one complete file
      db.close();
      copyFileSync(USERS_PATH, join(dir, USERS_PATH));
      for (const u of Object.values(users)) {
        const p = guardV2Paths(u.network, u.wallet);
        for (const f of [p.code, p.info]) copyFileSync(f, join(dir, "guards", basename(f)));
      }
      // From here on this copy is out of date, even if the answer gets lost.
      writeFileSync(MOVED_PATH, "The bot runs on the server now. See scripts/server.mjs.\n");
      try {
        await remote("data-in", { input: tar(["-czf", "-", "-C", dir, "data", "guards"]) });
      } catch (err) {
        throw new Error(`${err.message} The bot here stays off, in case the data did arrive. To undo the move: npm run server -- back`);
      }
    });
    console.log("Moved. The bot on this computer refuses to start from now on.\nNext: npm run server -- start");
  },

  async back() {
    if (!existsSync(MOVED_PATH)) throw new Error("The bot's data is already here.");
    if (!(await serverHasData())) {
      rmSync(MOVED_PATH);
      console.log("The server has no bot data, so the copy here is the right one. Start the bot here with: npm run bot");
      return;
    }
    const data = await remote("data-out", { capture: true });
    await inTempFolder(async (dir) => {
      tar(["-xzf", "-", "-C", dir, "data/drops.db", "data/users.json"], { input: data });
      const db = new DatabaseSync(join(dir, DROPS_PATH), { readOnly: true });
      const ok = db.prepare("PRAGMA integrity_check").get().integrity_check === "ok";
      db.close();
      if (!ok) throw new Error("The data arrived damaged. Nothing was changed.");
      loadUsers(join(dir, USERS_PATH));
      await remote("data-retire");
      copyFileSync(DROPS_PATH, `${DROPS_PATH}.before-back`);
      for (const f of [DROPS_PATH, USERS_PATH]) writeFileSync(f, readFileSync(join(dir, f)), { mode: 0o600 });
    });
    rmSync(MOVED_PATH);
    console.log("The bot's data is back. Start the bot here with: npm run bot");
  },

  start: () => remote("start"),
  stop: () => remote("stop"),
  restart: () => remote("restart"),
  status: () => remote("status"),
};

const command = args[0];
if (!Object.hasOwn(commands, command ?? "")) {
  console.error(`Use: npm run server -- <${Object.keys(commands).join(" | ")}>`);
  process.exitCode = 1;
} else {
  await commands[command]().catch((err) => {
    console.error(`\n${err.message}`);
    process.exitCode = 1;
  });
}
