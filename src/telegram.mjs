// A minimal client for Telegram's official Bot API (https://core.telegram.org/bots/api).
// Plain fetch, no extra package. The bot token is part of every request URL, so
// errors from here never include the URL or the token.

export const TELEGRAM_API = "https://api.telegram.org";
export const TOKEN_ENV = "TELEGRAM_BOT_TOKEN";

// BotFather tokens look like 123456789:AAH... (bot id, colon, ~35 characters).
export function isBotTokenShape(token) {
  return typeof token === "string" && /^[0-9]{5,15}:[A-Za-z0-9_-]{30,60}$/.test(token);
}

// The bot's id is the part before the colon. It is not secret.
export function botIdFromToken(token) {
  return token.split(":")[0];
}

function scrub(text, token) {
  return String(text).split(token).join("<token>");
}

// Calls one Bot API method. Returns `result`, or throws an Error whose message
// never contains the token.
export async function telegram(token, method, params = {}, { timeoutMs = 15000 } = {}) {
  if (!isBotTokenShape(token)) throw new Error("The bot token is missing or doesn't look like a BotFather token.");
  if (!/^[a-zA-Z]+$/.test(method)) throw new Error(`Bad Bot API method: ${method}`);
  let res;
  let body;
  try {
    res = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    });
    body = await res.json().catch(() => null);
  } catch (err) {
    throw new Error(`Could not reach Telegram (${method}): ${scrub(err.name === "TimeoutError" ? "timed out" : err.message, token)}`);
  }
  if (!body || body.ok !== true) {
    const why = body && body.description ? scrub(body.description, token).slice(0, 200) : `HTTP ${res.status}`;
    const err = new Error(`Telegram refused ${method}: ${why}`);
    err.status = res.status;
    throw err;
  }
  return body.result;
}
