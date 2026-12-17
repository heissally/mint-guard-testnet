// How this computer talks to the bot's server (Milestone 7): plain ssh, with
// your SSH key. Which server it is stays in data/server.json (git-ignored).
// Secrets and files go through ssh's input, never on a command line.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isPublicName } from "./settings.mjs";

export const SERVER_PATH = "data/server.json";
export const MOVED_PATH = "data/MOVED-TO-SERVER";
export const REMOTE = "sudo bash /opt/mint-guard/bin/remote.sh";

// "me@203.0.113.7" and "my-name.duckdns.org". Strict, as both end up in commands.
export function checkServer(s) {
  const m = s && typeof s.to === "string" && s.to.match(/^[a-z_][a-z0-9_-]{0,31}@((\d{1,3}\.){3}\d{1,3})$/);
  if (!m || m[1].split(".").some((n) => Number(n) > 255)) throw new Error("--to needs your server's login name and IP address, like me@203.0.113.7");
  if (!isPublicName(s.name)) throw new Error("--name needs the page's full name in small letters, like my-name.duckdns.org");
  return { to: s.to, name: s.name, ip: m[1] };
}

export function loadServer() {
  if (!existsSync(SERVER_PATH)) throw new Error("No server is set up yet. Start with: npm run server -- setup");
  return checkServer(JSON.parse(readFileSync(SERVER_PATH, "utf8")));
}

export function saveServer({ to, name }) {
  mkdirSync("data", { recursive: true });
  writeFileSync(SERVER_PATH, JSON.stringify({ to, name }, null, 2) + "\n", { mode: 0o600 });
}

// Runs one fixed command on the server. Only a key can log in: password login
// is off, here and (after setup) there. Returns what it printed if `capture`.
export function ssh(to, command, { input = null, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", ["-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no", "-o", "ForwardAgent=no", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=30", "--", to, command], { stdio: [input === null ? "ignore" : "pipe", capture ? "pipe" : "inherit", "inherit"] });
    const out = [];
    if (capture) child.stdout.on("data", (c) => out.push(c));
    child.on("error", () => reject(new Error("Couldn't start ssh.")));
    if (input !== null) {
      child.stdin.on("error", () => {}); // the exit code says what happened
      child.stdin.end(input);
    }
    child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(code === 255 ? "Couldn't log in to the server (see ssh's message above)." : "The server stopped with the message above."))));
  });
}

export const sendStage = (text) => ssh(loadServer().to, `${REMOTE} stage`, { input: text });
