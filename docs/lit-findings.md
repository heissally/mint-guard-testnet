# What the Lit docs say (checked Dec 3, 2026)

Sources: developer.litprotocol.com pages for Quick Start, Dashboard, API, API
Keys, Groups, Account Modes, Pricing, Limits, Lit Actions overview, Lit
Actions SDK, Examples, Patterns, Derived Actions and Lit Triggers.

## How the pieces fit

| Piece | What it is | In Mint Guard |
| --- | --- | --- |
| Account key | Master admin key. Manages everything, **cannot run actions**. | Stays with the project owner (password manager). Never on the server. |
| Usage key | Runs actions. Its `execute_in_groups` list says which groups it may use. | The only Lit credential on the server. Execute-only, one group. |
| Group | A list of action CIDs and PKP wallets that may be used together. | `mint-guard-probe` now, `mint-guard` later. |
| PKP | A wallet whose key is made and kept inside Lit's TEE. | The minting wallet. |
| Lit Action | JavaScript identified by its CID (a hash of the code). | `probe.js` now, the mint guard later. |
| Action identity key | A key every action gets, derived from its own CID. | Option for per-user wallets (used since Milestone 3). |

Every request: Lit hashes the code to a CID, checks the usage key may run that
CID, runs `main(js_params)`, and every `getPrivateKey({ pkpId })` call checks
that the PKP is in a group with that CID.

## API facts we rely on

- Run an action: `POST https://api2.chipotle.litprotocol.com/core/v1/lit_action`,
  header `X-Api-Key: <usage key>`, body `{ "code": "...", "js_params": {...} }`.
  Answer: `{ "response": <what main returned>, "logs": "...", "has_error": false }`.
- Add header `X-Privacy-Mode: true` so Lit doesn't log params or output.
- The action is `async function main(params) { ... return value; }`.
- Signing: `new ethers.Wallet(await Lit.Actions.getPrivateKey({ pkpId }))`, then
  `wallet.signTransaction(tx)` returns the raw signed transaction without sending.
  `ethers` v5 is a global.
- The action's code DOES see the raw private key in memory. Safety comes from the
  code being fixed by its CID and reviewed, not from the key being hidden from it.
- CID of code: `POST /core/v1/get_lit_action_ipfs_id` with the code as a JSON string.
- `ipfs_id` can replace `code` only if Lit still has that code cached; otherwise 400.
- New permissions take a short, variable time to start working: retry, don't sleep.
- Old hostname `api.chipotle.litprotocol.com` is retired Dec 31, 2026. Use `api2`.

## Costs and limits

- Action run: $0.01 per second (a signature is about $0.01). Management write: $0.01.
  Reads are free. Minimum top-up $5.
- Per run: 15 min max, 64 MB memory, 50 outbound HTTP requests, 10 key/sign
  operations, 1 MB response, 100 KB logs, 16 MB code + params.
- No request-rate limit is documented.
- Lit Triggers: schedules under 30 seconds are rejected (confirmed).

## Security rules that come from the docs

- A wildcard usage key (`execute_in_groups: [0]`, the Dashboard's "All Options")
  can run any code. Never put one on the server.
- A group with "all actions permitted" lets any code use its PKPs, and with
  "all wallets permitted" any wallet, including usage-key wallets whose key is a
  usage credential. Use neither for Mint Guard groups.
- Whoever holds the account key can add a new CID to the group and then use the
  PKP with it. In API mode Lit's server relays these admin writes.
- Code in the action is trusted, `js_params` are not: every rule must be in the code.
- Do every check before asking for the key; return one fixed error after touching it.
