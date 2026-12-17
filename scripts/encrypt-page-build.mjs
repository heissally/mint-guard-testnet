// Builds tools/encrypt-key.html: the local, offline page where a user encrypts
// their WL wallet key for their guard (docs/milestone-3-design.md, option D).
//
// Usage: npm run page:build
//
// It takes tools/encrypt-key.template.html, embeds ethers' browser build from
// node_modules (its exact bytes are pinned by package-lock.json), and fills in
// the security policy: no network, no images, no forms, and only these exact
// scripts may run (each pinned by its SHA-256 hash). The result is one file
// that a user can save and open from their own computer.
// test/encrypt-page.test.mjs checks the committed page matches a fresh build.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
export const PAGE_TEMPLATE = root("tools/encrypt-key.template.html");
export const PAGE_OUTPUT = root("tools/encrypt-key.html");
const require = createRequire(import.meta.url);
export const ETHERS_BUNDLE = require.resolve("ethers/dist/ethers.umd.min.js");

const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("base64");

export function buildPage(template = readFileSync(PAGE_TEMPLATE, "utf8"), bundle = readFileSync(ETHERS_BUNDLE, "utf8")) {
  if (bundle.includes("</script")) throw new Error("the ethers bundle contains </script>; it can't be embedded as is");
  const version = require("ethers/package.json").version;
  const bundleHex = createHash("sha256").update(bundle, "utf8").digest("hex");
  const header = `/* ethers ${version} (MIT license, https://github.com/ethers-io/ethers.js), dist/ethers.umd.min.js, sha256 ${bundleHex} */\n`;
  let html = template.replace("__ETHERS__", () => header + bundle);
  // Hash every inline script exactly as it appears, for the security policy.
  const scripts = [...html.matchAll(/<script(?: id="[a-z]+")?>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (scripts.length !== 3) throw new Error(`expected 3 scripts, found ${scripts.length}`);
  const csp = [
    "default-src 'none'",
    `script-src ${scripts.map((s) => `'sha256-${sha256(s)}'`).join(" ")}`,
    "style-src 'unsafe-inline'",
    "img-src 'none'",
    "connect-src 'none'",
    "font-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  html = html.replace("__CSP__", csp);
  return { html, ethersVersion: version, bundleSha256: bundleHex };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { html, ethersVersion, bundleSha256 } = buildPage();
  writeFileSync(PAGE_OUTPUT, html);
  console.log(`Built tools/encrypt-key.html (${Math.round(html.length / 1024)} KB) with ethers ${ethersVersion} (sha256 ${bundleSha256.slice(0, 16)}…).`);
  console.log(`Page SHA-256: ${createHash("sha256").update(html, "utf8").digest("hex")}`);
}
