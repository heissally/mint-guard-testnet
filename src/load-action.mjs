// Loads a Lit Action file so it can run on your own computer, for tests.
//
// Inside Lit, an action gets two globals: `Lit` (the Lit SDK) and `ethers`
// (ethers v5). Here we hand it a fake `Lit` and the real ethers v5, run the
// exact same file text that we send to Lit, and get back its main() function.

import { readFileSync } from "node:fs";
import { ethers } from "ethers";

export function readActionCode(path) {
  return readFileSync(path, "utf8");
}

export function loadAction(path, fakeLit) {
  const code = readActionCode(path);
  // eslint-disable-next-line no-new-func
  const factory = new Function("Lit", "LitActions", "ethers", `${code}\nreturn main;`);
  return factory(fakeLit, fakeLit.Actions, ethers);
}

// A fake Lit that knows the key of exactly one test wallet.
// It records every call so tests can check when the key was requested.
export function makeFakeLit(testWallet) {
  const calls = [];
  const Lit = {
    Actions: {
      async getPrivateKey({ pkpId }) {
        calls.push({ fn: "getPrivateKey", pkpId });
        if (typeof pkpId !== "string" || pkpId.toLowerCase() !== testWallet.address.toLowerCase()) {
          throw new Error("PKP not permitted in this group");
        }
        return testWallet.privateKey;
      },
    },
  };
  return { Lit, calls };
}
