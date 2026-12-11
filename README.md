# x402 tools for Vercel AI SDK: Blockchain IQ

Give a [Vercel AI SDK](https://ai-sdk.dev) agent pay-per-call crypto market data from [Blockchain IQ](https://www.blockchainiq.co/agents). There is no account and no API key: each paid call returns HTTP 402, the tool pays a few cents in USDC on Base with [x402](https://x402.org), and the agent gets JSON back with the settlement transaction hash.

What you get:

- Six AI SDK tools (`tool()` with zod input schemas) that drop straight into `generateText` / `streamText`.
- Payment handled for you, with hard limits: Base USDC only, Blockchain IQ's payTo only, a per-tool price cap and a session budget that holds even when tools run in parallel.
- Clear errors with stable codes (`PRICE_ABOVE_CAP`, `BUDGET_EXCEEDED`, `UPSTREAM_ERROR` and so on) that a model can read and act on, plus `charged` and `retryable` flags.
- `biq_trade_window`: turns the $0.01 market brief into a clear / caution / wait answer to "is this a sensible moment to trade or rebalance?".
- Optional pre-pay guard that asks a second service to check the exact payment before the wallet signs it (see "Optional pre-pay guard" below for disclosure).

Not an official Blockchain IQ package. Market data and analysis, not investment advice.

## Quick start (about 2 minutes)

Requirements: Node.js 20.18 or newer, npm.

```bash
git clone https://github.com/Sipi-bot/x402-vercel-ai-sdk-tools.git
cd x402-vercel-ai-sdk-tools
npm install
npm test            # offline, no wallet, no network: 28 tests
npm run sample      # free Blockchain IQ call, no wallet
npm run price       # shows the live 402 price of the brief; signs nothing
```

Make one paid call ($0.01 USDC on Base):

```bash
cp .env.example .env
# put a throwaway wallet's private key in .env as AGENT_PRIVATE_KEY=0x...
# the wallet needs at least 0.01 USDC on Base; no ETH is needed (the payment is a gasless EIP-3009 authorization)
npm run paid-call
```

You can also pass the key inline instead of using `.env`: `AGENT_PRIVATE_KEY=0x... npm run paid-call`.

Expected output (values will differ):

```text
Paying from 0xYourWallet (budget $0.01, Blockchain IQ payTo only)...
Trade window: CAUTION
  - 1 event(s) of importance 3+ in the next 24h; next: US CPI in 9.5h
  BTC: 90123 (1.2% 24h)
  ...
Paid: $0.01 USDC, settled: true
Transaction: 0x...
Explorer: https://basescan.org/tx/0x...
```

A real run of this command on 11 Dec 2026 paid Blockchain IQ $0.01 on Base: [0xe6e613ae14e785f7cdfe56241bc5c44bff25df589094eea294d6224b762975de](https://basescan.org/tx/0xe6e613ae14e785f7cdfe56241bc5c44bff25df589094eea294d6224b762975de).

`npm run paid-call` exits with code 0 only when the payment settled and a transaction hash came back. The budget is set to exactly $0.01, so it cannot pay twice.

## Use it in your agent

```js
import { generateText, stepCountIs } from "ai";
import { privateKeyToAccount } from "viem/accounts";
import { createBiqTools } from "x402-vercel-ai-sdk-tools";

const tools = createBiqTools({
  signer: privateKeyToAccount(process.env.AGENT_PRIVATE_KEY),
  budgetUsd: 0.25, // lifetime cap for this tool set
  onPayment: (p) => console.log("paid", p.amountUsd, p.transaction),
});

const { text } = await generateText({
  model: "openai/gpt-5-mini", // any AI SDK model
  tools,
  stopWhen: stepCountIs(5),
  prompt: "Is the next 24 hours a sensible window to rebalance BTC/ETH?",
});
```

A runnable version is in `examples/agent.mjs` (`npm run agent`, needs `AI_GATEWAY_API_KEY` for the model and `AGENT_PRIVATE_KEY` for the paid tools). The tests also run a full `generateText` loop with the AI SDK's mock model, so you can see the tool flow without any model key.

## Tools

| Tool | Blockchain IQ resource | Price cap | What it returns |
| --- | --- | --- | --- |
| `biq_free_sample` | `GET /sample` | free | Bitcoin network activity for the latest UTC day |
| `biq_market_brief` | `GET /brief` | $0.01 | BTC, ETH, SOL, XRP prices and moves, events in the next 48h, risk flags |
| `biq_event_risk` | `GET /event-risk?days&minImportance` | $0.05 | Scheduled market-moving events with importance and official source |
| `biq_stablecoins` | `GET /stablecoins` | $0.02 | USDC and EURC supply, issuance, pause state, blacklist counts |
| `biq_x402_market` | `GET /x402-market` | $0.02 | Blockchain IQ's x402 Conformance Index of sellers |
| `biq_trade_window` | `GET /brief` | $0.01 | `clear` / `caution` / `wait` with reasons (see below) |

Prices come from the free catalog at https://www.blockchainiq.co/api/x402/v1. The cap is the most a tool will pay. If Blockchain IQ raises a price above it, the tool refuses with `PRICE_ABOVE_CAP` instead of paying more.

Every tool returns either

```js
{ ok: true, data, meta: { source, disclaimer, terms, ... }, payment: { success, transaction, network, payer, amountUsd, explorer } | null, guard, budget }
```

or

```js
{ ok: false, error: { code, message, retryable, charged }, budget }
```

Pass `throwOnError: true` to `createBiqTools` if you prefer exceptions (`BiqToolError` with the same fields).

### biq_trade_window

One $0.01 brief call, then a deterministic check:

- `wait`: an event of importance 3 (CPI, jobs report, FOMC and similar) is due within `bufferHours` (default 2), or was released in the last hour.
- `caution`: such an event is due within `horizonHours` (default 24), or a coin moved at least `bigMovePct` (default 5%) in 24 hours.
- `clear`: neither.

Event times from Blockchain IQ are US Eastern; the tool converts them to UTC with daylight saving handled. It is a scheduling heuristic, not a trading signal.

## Payment safety

Before the wallet signs anything, the payer checks the 402 challenge:

1. Network is Base (`eip155:8453`), asset is Base USDC, scheme is `exact`. Solana and Polygon options are ignored.
2. payTo is on the allow-list (default: Blockchain IQ's published Base address `0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e`).
3. Amount is at most the tool's cap.
4. The session budget has room. The amount is reserved before signing, so parallel tool calls cannot overspend, and released again if the call fails.
5. If you configured a guard, it must allow the payment.

If any check fails, nothing is signed and the tool returns the matching error code.

### Error codes

| Code | Meaning | Charged |
| --- | --- | --- |
| `NO_WALLET` | Paid tool called without a signer | no |
| `PRICE_ABOVE_CAP` | 402 asked for more than the tool allows | no |
| `PAYTO_NOT_ALLOWED` | 402 asked to pay an address not on the allow-list | no |
| `UNSUPPORTED_PAYMENT` | No exact USDC option on Base | no |
| `BUDGET_EXCEEDED` | Payment would go over `budgetUsd` | no |
| `GUARD_BLOCKED` | The pre-pay guard said do not sign | no |
| `GUARD_UNAVAILABLE` | The guard gave no verdict (default: do not pay) | no |
| `PAYMENT_REJECTED` | Server answered 402 again after the payment | no |
| `UPSTREAM_ERROR` | HTTP 4xx/5xx from Blockchain IQ; `retryable` for 429 and 5xx | no (Blockchain IQ does not charge errors) |
| `NETWORK_ERROR` | Fetch failed or timed out | no |
| `INVALID_RESPONSE` | 200 with a body that is not JSON | possibly, see `charged` |

## Optional pre-pay guard (Sign-or-Stop)

**Disclosure: Sign-or-Stop is our own service, run by Sipiteno Ltd, the authors of this repository. It is off by default and nothing in this package calls it unless you turn it on.**

When enabled, the guard sends the exact EIP-3009 `TransferWithAuthorization` your wallet is about to sign (token, recipient, amount, expiry; placeholder nonce) to [Sign-or-Stop](https://sipiteno.com/api/x402/sign-or-stop) and gets back `allow`, `warn` or `block` with reasons. It never signs or moves funds itself.

```js
import { createBiqTools, signOrStopGuard } from "x402-vercel-ai-sdk-tools";

const guard = signOrStopGuard({
  signer,               // same viem account
  mode: "free",         // "free": Sign-In-With-X login, 20 checks per wallet per UTC day, no payment
                        // "paid": $0.01 USDC on Base per check, paid to Sipiteno
  onUnavailable: "block", // or "allow" to pay anyway when no verdict comes back
  stopOn: ["block"],      // add "warn" to be stricter
});
const tools = createBiqTools({ signer, guard });
```

Try it with the paid call: `npm run paid-call -- --guard`.

For a $0.01 data call the guard is mostly a demonstration. It earns its keep when the same agent also pays services you did not pick yourself, because it checks the recipient and amount of every authorization before the wallet signs.

## Project layout

```text
src/
  tools.js         AI SDK tools
  payment.js       x402 payer: checks, budget, settlement proof, errors
  guard.js         optional Sign-or-Stop pre-pay guard
  trade-window.js  clear / caution / wait logic (pure)
  catalog.js       resource paths, price caps, Blockchain IQ payTo
  errors.js        error codes
examples/          sample, price, paid-call, agent
test/              node:test suites, all offline with a fake Blockchain IQ
```

## Security

- No keys are stored in this repository. `.env` is git-ignored, and a test fails if anything that looks like a private key or API key is committed.
- Use a throwaway wallet with only a few cents of USDC.
- The example scripts never print the private key.

## License

MIT, see [LICENSE](LICENSE). Built by Sipiteno Ltd (Larnaca, Cyprus) for the Blockchain IQ Happy Holidays Build Contest, Vercel AI SDK slot.
