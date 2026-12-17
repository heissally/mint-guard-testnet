// Terminal questions for setup scripts.
// (scripts/lit-add-action.mjs has its own copy of the same code; it is left as it is.)

import { createInterface } from "node:readline/promises";

// A visible question (for "yes").
export async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

// Cleans a pasted key or token: removes the invisible codes some terminals put
// around a paste (ESC[200~ and ESC[201~), then every space, line break and
// zero-width character. Keys and tokens never contain any of these.
export const cleanPaste = (text) => text.replace(/\u001b\[[0-9;?]*[A-Za-z~]/g, "").replace(/[\s\u0000-\u001f\u007f\u200b-\u200f\u2060\ufeff]/g, "");

// A hidden question: what you type or paste is not shown on screen. Enter does
// nothing until there is something to send, so a paste may start with a line break.
export function askHidden(question) {
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new Error("Run this in a normal terminal window: the hidden prompt needs one.");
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
        if ((ch === "\r" || ch === "\n") && cleanPaste(value) === "") continue;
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
