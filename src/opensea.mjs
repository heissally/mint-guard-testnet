// Small client for OpenSea's official API (docs.opensea.io). Never the
// private website API. Reads OPENSEA_API_KEY from .env.

export const OPENSEA_API = "https://api.opensea.io/api/v2";
export const ROBINHOOD_CHAIN_SLUG = "robinhood";

// Calls the API. Returns { status, body, rateLimit, retryAfter } and never throws on HTTP errors,
// so scripts can show OpenSea's own error code (for example NOT_MINTING).
export async function opensea(path, { method = "GET", body } = {}) {
  const key = process.env.OPENSEA_API_KEY;
  if (!key) throw new Error("OPENSEA_API_KEY is missing from your .env file. Run npm run opensea:save-key first.");
  const res = await fetch(`${OPENSEA_API}${path}`, {
    method,
    headers: {
      accept: "application/json",
      "X-API-KEY": key,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(`OpenSea refused the API key (HTTP ${res.status}). To see whether it has expired: npm run opensea:check-key`);
  }
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text.slice(0, 300) };
  }
  const rateLimit = {
    limit: res.headers.get("x-ratelimit-limit"),
    remaining: res.headers.get("x-ratelimit-remaining"),
    reset: res.headers.get("x-ratelimit-reset"),
  };
  // A 429 ("too many requests") is returned, not thrown: retryAfter says how
  // many seconds OpenSea wants us to wait.
  return { status: res.status, body: parsed, rateLimit, retryAfter: res.headers.get("retry-after") };
}

// Turns a stage's price into words: "0.01 ETH" or "12.5 of token 0x...".
export function stagePrice(stage, formatUnits) {
  if (stage.price == null) return "price not set";
  const native = !stage.price_currency_address || /^0x0{40}$/i.test(stage.price_currency_address);
  return native ? `${formatUnits(stage.price, 18)} ETH` : `${stage.price} (smallest units) of token ${stage.price_currency_address}`;
}
