// Small client for the Lit Chipotle REST API.
// Docs: https://developer.litprotocol.com/management/api_direct.md
//
// We only need two calls:
//   POST /core/v1/get_lit_action_ipfs_id  -> the CID of some code (no key needed)
//   POST /core/v1/lit_action              -> run code with a usage key

export const LIT_API_BASE = "https://api2.chipotle.litprotocol.com/core/v1";

// Asks Lit for the CID (the fingerprint) of the exact code text.
export async function getActionCid(code) {
  const res = await fetch(`${LIT_API_BASE}/get_lit_action_ipfs_id`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(code),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Lit returned HTTP ${res.status} when computing the CID: ${text}`);
  }
  return JSON.parse(text);
}

// LIT: this is the only place the server talks to Lit. It sends the action's
// code and the usage key; Lit checks the key may run that code's CID, runs it
// in the TEE and returns only what the action returns.
// Runs a Lit Action. Returns { response, logs, hasError, ms }.
// `X-Privacy-Mode: true` asks Lit not to write our params or output to its logs.
// Errors carry `status` when Lit answered with an HTTP error.
export async function runLitAction({ usageKey, code, jsParams, timeoutMs }) {
  if (!usageKey) throw new Error("LIT_USAGE_KEY is missing from your .env file");
  const started = performance.now();
  const res = await fetch(`${LIT_API_BASE}/lit_action`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Api-Key": usageKey,
      "X-Privacy-Mode": "true",
    },
    body: JSON.stringify({ code, js_params: jsParams }),
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
  const fail = (message) => { throw Object.assign(new Error(message), { status: res.status }); };
  const ms = Math.round(performance.now() - started);
  const text = await res.text();

  if (res.status === 403) {
    fail(
      "Lit said 403 (not allowed). Usually this means the CID of this exact file is not in a " +
        "group your usage key can run, or the file changed after you registered its CID. " +
        `Lit's message: ${text}`,
    );
  }
  if (res.status === 402) {
    fail("Lit said 402 (payment required): your Lit account is out of credits.");
  }
  if (!res.ok) {
    fail(`Lit returned HTTP ${res.status}: ${text}`);
  }

  const body = JSON.parse(text);
  return { response: body.response, logs: body.logs, hasError: body.has_error, ms };
}
