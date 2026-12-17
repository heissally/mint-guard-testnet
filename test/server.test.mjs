// Milestone 7: the bot's server. The real server scripts run here against a
// stand-in folder, with harmless stand-ins for Linux's own commands.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ethers } from "ethers";
import { SERVER_SECRETS, publicUrl, readSettings } from "../src/settings.mjs";
import { checkServer } from "../src/server-link.mjs";
import { whyNotNow } from "../src/quiet.mjs";
import { checkTestStage } from "../src/drop-reader.mjs";
import { presignMints, presignedMintTx, seadropDomain, buildMintSigned, stageMintParams, TEST_STAGE } from "../src/testdrop.mjs";
import { seadropInterface } from "../src/seadrop.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const temp = () => mkdtempSync(join(tmpdir(), "mg-server-"));

test("settings: on a server only systemd's secrets count, never a .env", () => {
  const dir = temp();
  writeFileSync(join(dir, ".env"), "LIT_USAGE_KEY=from-env-file\nTELEGRAM_BOT_TOKEN=from-env-file\n");
  writeFileSync(join(dir, "LIT_USAGE_KEY"), "from-systemd\n");
  const names = ["LIT_USAGE_KEY", "TELEGRAM_BOT_TOKEN"];
  assert.deepEqual(readSettings(names, { env: { CREDENTIALS_DIRECTORY: dir }, envPath: join(dir, ".env") }), { LIT_USAGE_KEY: "from-systemd" });
  assert.deepEqual(readSettings(names, { env: {}, envPath: join(dir, ".env") }), { LIT_USAGE_KEY: "from-env-file", TELEGRAM_BOT_TOKEN: "from-env-file" });
  assert.throws(() => readSettings(["../x"], { env: { CREDENTIALS_DIRECTORY: dir } }));
});

test("the public address must be https and a plain name", () => {
  assert.equal(publicUrl(undefined), null);
  assert.equal(publicUrl("https://my-name.duckdns.org"), "https://my-name.duckdns.org");
  for (const bad of ["http://my-name.duckdns.org", "https://my-name.duckdns.org/", "https://my-name.duckdns.org:444", "https://1.2.3.4", "https://localhost", "https://a@b.org", "my-name.duckdns.org"]) assert.throws(() => publicUrl(bad), /PUBLIC_URL/, bad);
});

test("the server's address and name can't carry anything else into a command", () => {
  assert.equal(checkServer({ to: "me@203.0.113.7", name: "my-name.duckdns.org" }).ip, "203.0.113.7");
  for (const to of [undefined, "203.0.113.7", "-oProxyCommand=x@203.0.113.7", "me@203.0.113.999", "me@203.0.113.7;id", "me@host"]) assert.throws(() => checkServer({ to, name: "a.org" }), /--to/);
  for (const name of [undefined, "a", "A.org", "a.org;id", "$(id).org", "a..org", "203.0.113.7"]) assert.throws(() => checkServer({ to: "me@203.0.113.7", name }), /--name/);
});

test("mint data signed in advance: same as signing on demand, for linked wallets only, a new signature per drop", async () => {
  const signer = ethers.Wallet.createRandom();
  const wallet = ethers.Wallet.createRandom().address;
  const stage = { nftContract: ethers.utils.getAddress("0x" + "d4".repeat(20)), dropSlug: "t", stageIndex: 1, priceWei: "100000000000000", maxPerWallet: 5, startTime: 1_800_000_000, endTime: 1_800_086_400 };
  stage.presigned = await presignMints(signer, 46630, stage, [wallet]);
  const stored = checkTestStage(JSON.parse(JSON.stringify(stage)));
  assert.ok(!JSON.stringify(stored).includes(signer.privateKey.slice(2)), "the key isn't in the file");
  const d = { id: 6, nftContract: stage.nftContract, wallet, quantity: 2 };
  const tx = presignedMintTx(stored, d);
  const mintParams = stageMintParams(stage.startTime, stage.endTime, { ...TEST_STAGE, maxTotalMintableByWallet: 5 });
  const { salt } = stage.presigned.mints[wallet][1];
  assert.deepEqual(tx, await buildMintSigned(signer, 46630, { nftContract: stage.nftContract, minter: wallet, feeRecipient: signer.address, quantity: 2, mintParams, salt }));
  assert.equal(tx.value, "200000000000000");
  const salts = [6, 7, 8, 9, 10].map((id) => seadropInterface.parseTransaction({ data: presignedMintTx(stored, { ...d, id }).data }).args.salt.toString());
  assert.equal(new Set(salts).size, 5);
  assert.equal(seadropDomain(46630).chainId, 46630);
  for (const [s, x] of [[null, d], [{ ...stored, presigned: undefined }, d], [stored, { ...d, wallet: signer.address }], [stored, { ...d, nftContract: wallet }], [stored, { ...d, quantity: 0 }]]) assert.throws(() => presignedMintTx(s, x), /no mint data/);
  for (const bad of [null, {}, { feeRecipient: "x", mints: {} }, { feeRecipient: wallet, mints: { [wallet]: [{ salt: "1", signature: "0x12" }] } }]) assert.throws(() => checkTestStage({ ...stage, presigned: bad }), /malformed/);
});

test("not a safe moment: a mint is running, or an approved drop opens within 20 minutes", () => {
  const at = (running, opens) => whyNotNow({ running: () => running, waiting: () => opens.map((o, i) => ({ id: i + 1, approval: { notBefore: String(o) } })) }, 1000);
  assert.equal(at([], [1000 + 1201, 900]), null);
  assert.match(at([{}], []), /running/);
  assert.match(at([], [1000 + 1199]), /Drop 1 opens/);
});

test("the service and Caddy: the bot gets its secrets, no rights, and only three paths are public", () => {
  const unit = read("server/mint-guard.service");
  for (const n of SERVER_SECRETS) assert.ok(unit.includes(`LoadCredentialEncrypted=${n}:/etc/mint-guard/secrets/${n}.cred`), n);
  assert.equal(unit.match(/LoadCredentialEncrypted=/g).length, SERVER_SECRETS.length);
  for (const line of ["User=mint-guard", "NoNewPrivileges=yes", "ProtectSystem=strict", "Restart=always"]) assert.ok(unit.includes(line), line);
  const caddy = read("server/Caddyfile");
  assert.match(caddy, /@page path \/approve \/api\/approval \/api\/sign\n/);
  assert.match(caddy, /reverse_proxy 127\.0\.0\.1:8787/);
  assert.ok(read("server/remote.sh").includes(`NAMES="${SERVER_SECRETS.join(" ")}"`));
});

// --- the real scripts, on a stand-in server ---

const STANDINS = {
  id: '[ "$1" = -u ] && echo 0 || exit 0',
  systemctl: 'echo "systemctl $*" >> "$LOG"; [ "$1" = is-active ] && { [ -e "$MINT_GUARD_ROOT/up" ] || exit 3; }; [ "$1" = start ] && touch "$MINT_GUARD_ROOT/up"; [ "$1" = stop ] && rm -f "$MINT_GUARD_ROOT/up"; exit 0',
  // Not real encryption: base64 with the name in front, enough to see what went in.
  "systemd-creds": 'for a; do case "$a" in --name=*) n="${a#--name=}";; esac; out="$a"; done; { printf "%s:" "$n"; base64; } > "$out"',
  install: 'a=(); while [ $# -gt 0 ]; do case "$1" in -o|-g) shift 2;; *) a+=("$1"); shift;; esac; done; exec /usr/bin/install "${a[@]}"',
  runuser: 'while [ "$1" != -- ]; do shift; done; shift; exec "$@"',
  npm: 'echo "npm $*" >> "$LOG"; mkdir -p node_modules',
  caddy: 'echo "caddy $*" >> "$LOG"',
  swapon: 'echo present',
  uname: 'echo x86_64',
};
for (const c of ["chown", "apt-get", "ufw", "useradd", "sshd", "journalctl"]) STANDINS[c] = `echo "${c} $*" >> "$LOG"`;

function standIn() {
  const root = temp();
  const bin = join(root, "standins");
  mkdirSync(bin);
  for (const [name, body] of Object.entries(STANDINS)) {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  for (const d of ["etc/caddy", "etc/systemd/system", "opt/node-v24.21.0/bin"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "etc/os-release"), 'ID=debian\nVERSION_ID="13"\nPRETTY_NAME="Debian 13"\n');
  writeFileSync(join(root, "opt/node-v24.21.0/bin/node"), `#!/bin/bash\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(root, "opt/node-v24.21.0/bin/npm"), `#!/bin/bash\nexec "${join(bin, "npm")}" "$@"\n`, { mode: 0o755 });
  const env = { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, MINT_GUARD_ROOT: root, LOG: join(root, "log"), MINT_GUARD_WAIT: "0", TMPDIR: tmpdir() };
  const run = (script, args, input = "") => {
    const r = spawnSync("/bin/bash", [script, ...args], { env, input });
    return { code: r.status, out: r.stdout.toString(), err: r.stderr.toString(), raw: r.stdout };
  };
  const here = new URL("../", import.meta.url).pathname;
  return {
    root, p: (x) => join(root, x), log: () => readFileSync(join(root, "log"), "utf8"),
    setup: (...a) => run(join(here, "server/setup.sh"), a),
    remote: (args, input) => run(join(root, "opt/mint-guard/bin/remote.sh"), args, input),
    code: (dir) => execFileSync("tar", ["-czf", "-", "-C", dir, "."], { maxBuffer: 1 << 28, env: { ...process.env, COPYFILE_DISABLE: "1" } }),
    here,
  };
}
const CID = (c) => c.repeat(40);

test("the server scripts: set up, copy, secrets, data in, start, stop, data out", { skip: process.platform === "win32" }, () => {
  const s = standIn();
  try {
    assert.match(s.setup("bad name").err, /name is missing or malformed/);
    const r = s.setup("my-name.duckdns.org");
    assert.equal(r.code, 0, r.err);
    assert.match(readFileSync(s.p("etc/caddy/Caddyfile"), "utf8"), /^my-name\.duckdns\.org \{$/m);
    assert.equal(readFileSync(s.p("etc/mint-guard/settings"), "utf8"), "PUBLIC_URL=https://my-name.duckdns.org\n");
    assert.equal(s.setup("my-name.duckdns.org").code, 0, "safe to run again");

    // Starting needs the code, the secrets and the data, in that order.
    assert.match(s.remote(["start"]).err, /the code isn't here yet/);
    const src = temp();
    for (const d of ["server", "src", "scripts"]) execFileSync("cp", ["-R", join(s.here, d), src]);
    writeFileSync(join(src, "package.json"), '{"type":"module"}');
    assert.match(s.remote(["copy", "../../x"], "").err, /bad commit/);
    for (const c of ["a", "b", "c"]) assert.equal(s.remote(["copy", CID(c)], s.code(src)).code, 0);
    assert.deepEqual(readdirSync(s.p("opt/mint-guard/releases")).sort(), [CID("b"), CID("c")], "keeps the one before");
    assert.match(s.log(), /npm ci --omit=dev --ignore-scripts/);

    assert.match(s.remote(["start"]).err, /TELEGRAM_BOT_TOKEN is missing/);
    const secret = "S3CRET-value=with/odd+chars";
    const sec = s.remote(["secrets"], SERVER_SECRETS.map((n) => `${n}=${secret}\n`).join(""));
    assert.equal(sec.code, 0, sec.err);
    assert.ok(!(sec.out + sec.err + s.log()).includes("S3CRET"), "never printed, never on a command line");
    const cred = readFileSync(s.p("etc/mint-guard/secrets/LIT_USAGE_KEY.cred"), "utf8");
    assert.equal(Buffer.from(cred.split(":")[1], "base64").toString(), secret, "arrives exactly, with no line break");
    assert.match(s.remote(["secrets"], "PRIVATE_KEY=x\n").err, /unexpected secret name/);
    assert.match(s.remote(["secrets"], "LIT_USAGE_KEY=\n").err, /empty one/);

    assert.match(s.remote(["start"]).err, /data isn't here yet/);
    const data = temp();
    mkdirSync(join(data, "data")); mkdirSync(join(data, "guards"));
    writeFileSync(join(data, "data/users.json"), "{}");
    assert.match(s.remote(["data-in"], s.code(data)).err, /incomplete/);
    execFileSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", `import { openDrops } from ${JSON.stringify(join(s.here, "src/drops.mjs"))}; openDrops(${JSON.stringify(join(data, "data/drops.db"))}).close();`]);
    assert.equal(s.remote(["has-data"]).out, "no\n");
    assert.equal(s.remote(["data-in"], s.code(data)).code, 0);
    assert.equal(s.remote(["has-data"]).out, "yes\n");
    assert.match(s.remote(["data-in"], s.code(data)).err, /already has the bot's data/);
    assert.equal(s.remote(["stage"], '{"x":1}').code, 0);
    assert.equal(readFileSync(s.p("var/lib/mint-guard/data/teststage-testnet.json"), "utf8"), '{"x":1}');

    assert.equal(s.remote(["start"]).code, 0);
    assert.match(s.remote(["data-out"]).err, /stop the bot first/);
    assert.match(s.remote(["data-in"], "").err, /already has/);
    assert.equal(s.remote(["copy", CID("d")], s.code(src)).code, 0);
    assert.match(s.log(), /systemctl restart mint-guard/);

    // A mint is running: nothing may stop or update the bot.
    const sql = (q) => execFileSync(process.execPath, ["--no-warnings", "-e", `new (require("node:sqlite").DatabaseSync)(${JSON.stringify(s.p("var/lib/mint-guard/data/drops.db"))}).exec(${JSON.stringify(q)})`]);
    sql("INSERT INTO drops (id,telegram_id,chain_id,wallet,guard,nft_contract,drop_slug,name,stages,status,created_s) VALUES (1,'1',46630,'w','g','n','s','n','[]','approved',1); INSERT INTO mints (drop_id,wallet,state,started_s) VALUES (1,'w','running',1);");
    for (const a of [["stop"], ["restart"], ["copy", CID("e")]]) assert.match(s.remote(a, s.code(src)).err, /A mint is running.*not now/s, a[0]);
    assert.ok(!existsSync(s.p(`opt/mint-guard/releases/${CID("e")}`)));
    sql("UPDATE mints SET state = 'failed'");

    assert.equal(s.remote(["stop"]).code, 0);
    const out = s.remote(["data-out"]);
    assert.equal(out.code, 0);
    assert.match(execFileSync("tar", ["-tzf", "-"], { input: out.raw }).toString(), /data\/drops\.db/);
    assert.equal(s.remote(["data-retire"]).code, 0);
    assert.match(s.remote(["start"]).err, /data isn't here yet/);
    assert.match(s.remote(["anything"]).err, /unknown command/);
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});
