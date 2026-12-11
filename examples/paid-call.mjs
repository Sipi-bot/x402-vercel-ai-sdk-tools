// One paid call to Blockchain IQ's market brief ($0.01 USDC on Base) through the
// biq_trade_window tool, then prints the settlement proof (transaction hash).
//
//   npm run price        # dry run: shows the live 402 price, signs nothing
//   npm run paid-call    # pays once (needs AGENT_PRIVATE_KEY with >= $0.01 USDC on Base)
//   npm run paid-call -- --guard   # same, with the optional Sign-or-Stop pre-pay check
import { createBiqTools, signOrStopGuard, BIQ_BASE_URL } from "../src/index.js";
import { accountFromEnv } from "./_env.mjs";

const args = new Set(process.argv.slice(2));

if (args.has("--dry-run")) {
  const res = await fetch(`${BIQ_BASE_URL}/brief`, { headers: { accept: "application/json" } });
  const header = res.headers.get("payment-required");
  if (res.status !== 402 || !header) {
    console.error(`Expected HTTP 402 with a PAYMENT-REQUIRED header, got ${res.status}.`);
    process.exit(1);
  }
  const pr = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  const base = pr.accepts.find((a) => a.network === "eip155:8453");
  console.log(`GET ${BIQ_BASE_URL}/brief -> 402. Price on Base: $${Number(base.amount) / 1e6} USDC to ${base.payTo}. Nothing was signed.`);
  process.exit(0);
}

const signer = accountFromEnv();
if (!signer) {
  console.error("Set AGENT_PRIVATE_KEY (a wallet holding at least $0.01 USDC on Base; no ETH needed). See README.");
  process.exit(2);
}

const guard = args.has("--guard") ? signOrStopGuard({ signer, mode: "free" }) : undefined;
const tools = createBiqTools({ signer, budgetUsd: 0.01, guard });

console.log(`Paying from ${signer.address} (budget $0.01, Blockchain IQ payTo only)${guard ? ", Sign-or-Stop guard on" : ""}...`);
const r = await tools.biq_trade_window.execute({}, { toolCallId: "paid-call", messages: [] });

if (!r.ok) {
  console.error(`Failed: ${r.error.code}: ${r.error.message}`);
  if (/insufficient_funds/.test(r.error.message)) console.error(`Hint: send at least 0.01 USDC on Base to ${signer.address}.`);
  process.exit(1);
}
const w = r.data;
console.log(`Trade window: ${w.window.toUpperCase()}`);
for (const reason of w.reasons) console.log(`  - ${reason}`);
for (const c of w.coins) console.log(`  ${String(c.symbol).toUpperCase()}: ${c.price} (${c.change24h}% 24h)`);
if (r.guard) console.log(`Sign-or-Stop verdict before paying: ${r.guard.verdict ?? "none"} (${r.guard.reason})`);
console.log("");
console.log(`Paid: $${r.payment?.amountUsd} USDC, settled: ${r.payment?.success}`);
console.log(`Transaction: ${r.payment?.transaction}`);
console.log(`Explorer: ${r.payment?.explorer}`);
if (!r.payment?.success || !r.payment?.transaction) process.exit(1);
