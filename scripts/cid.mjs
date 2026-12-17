// Prints the CID (the fingerprint) of a Lit Action file.
// Usage: npm run cid                  (defaults to lit-actions/probe.js)
//        npm run cid -- lit-actions/other.js
//
// This sends the exact bytes of the file to Lit, so the CID always matches
// what our scripts later run. (Copy-pasting code into the Dashboard can add or
// drop a space or newline, which gives a different CID.)

import { createHash } from "node:crypto";
import { readActionCode } from "../src/load-action.mjs";
import { getActionCid } from "../src/lit.mjs";

const file = process.argv[2] || "lit-actions/probe.js";
const code = readActionCode(file);
const cid = await getActionCid(code);

console.log(`File:    ${file}`);
console.log(`Size:    ${Buffer.byteLength(code, "utf8")} bytes`);
console.log(`SHA-256: ${createHash("sha256").update(code, "utf8").digest("hex")}`);
console.log(`CID:     ${cid}`);
