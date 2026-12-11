import { test } from "node:test";
import assert from "node:assert/strict";
import { createBiqTools, BIQ_PAY_TO_BASE } from "../src/index.js";
import { fakeBiq, throwawaySigner, opts, FAKE_TX, accepts, b64 } from "./helpers.js";

test("exposes AI SDK tools with descriptions, schemas and execute", () => {
  const tools = createBiqTools();
  for (const name of ["biq_free_sample", "biq_market_brief", "biq_event_risk", "biq_stablecoins", "biq_x402_market", "biq_trade_window"]) {
    assert.ok(tools[name], name);
    assert.equal(typeof tools[name].execute, "function");
    assert.ok(tools[name].description.length > 40);
    assert.ok(tools[name].inputSchema);
  }
});

test("free sample works without a wallet and never signs", async () => {
  const biq = fakeBiq({ free: { data: { title: "Bitcoin Network" } } });
  const r = await createBiqTools({ fetch: biq.fetch }).biq_free_sample.execute({}, opts);
  assert.equal(r.ok, true);
  assert.equal(r.data.title, "Bitcoin Network");
  assert.equal(r.payment, null);
  assert.ok(biq.calls.every((c) => c.signature === null));
});

test("paid tool without a wallet returns NO_WALLET and signs nothing", async () => {
  const biq = fakeBiq();
  const r = await createBiqTools({ fetch: biq.fetch }).biq_market_brief.execute({}, opts);
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "NO_WALLET");
  assert.equal(r.error.charged, false);
  assert.ok(biq.calls.every((c) => c.signature === null));
});

test("402 -> signs exactly the Base USDC option to Blockchain IQ -> returns data and tx hash", async () => {
  const signer = throwawaySigner();
  const biq = fakeBiq();
  const receipts = [];
  const tools = createBiqTools({ signer, fetch: biq.fetch, onPayment: (p) => receipts.push(p) });
  const r = await tools.biq_market_brief.execute({}, opts);
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.data.coins[0].symbol, "btc");
  assert.equal(r.meta.source, "Blockchain IQ");
  assert.equal(r.payment.transaction, FAKE_TX);
  assert.equal(r.payment.amountUsd, 0.01);
  assert.equal(r.payment.explorer, `https://basescan.org/tx/${FAKE_TX}`);
  const signed = biq.calls.find((c) => c.signature).signature;
  assert.equal(signed.accepted.network, "eip155:8453");
  assert.equal(signed.accepted.payTo, BIQ_PAY_TO_BASE);
  assert.equal(signed.payload.authorization.value, "10000");
  assert.equal(signed.payload.authorization.from.toLowerCase(), signer.address.toLowerCase());
  assert.equal(receipts.length, 1);
  assert.equal(r.budget.spentUsd, 0.01);
});

test("refuses a price above the tool cap (PRICE_ABOVE_CAP), nothing signed", async () => {
  const biq = fakeBiq({ challenge: accepts({ amount: "20000" }) });
  const r = await createBiqTools({ signer: throwawaySigner(), fetch: biq.fetch }).biq_market_brief.execute({}, opts);
  assert.equal(r.error.code, "PRICE_ABOVE_CAP");
  assert.ok(biq.calls.every((c) => c.signature === null));
  assert.equal(r.budget.spentUsd, 0);
});

test("refuses an unknown payTo (PAYTO_NOT_ALLOWED), nothing signed", async () => {
  const biq = fakeBiq({ challenge: accepts({ payTo: "0x000000000000000000000000000000000000dEaD" }) });
  const r = await createBiqTools({ signer: throwawaySigner(), fetch: biq.fetch }).biq_market_brief.execute({}, opts);
  assert.equal(r.error.code, "PAYTO_NOT_ALLOWED");
  assert.ok(biq.calls.every((c) => c.signature === null));
});

test("refuses when no Base USDC option is offered (UNSUPPORTED_PAYMENT)", async () => {
  const biq = fakeBiq({ challenge: accepts().slice(1) });
  const r = await createBiqTools({ signer: throwawaySigner(), fetch: biq.fetch }).biq_market_brief.execute({}, opts);
  assert.equal(r.error.code, "UNSUPPORTED_PAYMENT");
  assert.ok(biq.calls.every((c) => c.signature === null));
});

test("session budget holds across calls (BUDGET_EXCEEDED)", async () => {
  const biq = fakeBiq();
  const tools = createBiqTools({ signer: throwawaySigner(), fetch: biq.fetch, budgetUsd: 0.015 });
  assert.equal((await tools.biq_market_brief.execute({}, opts)).ok, true);
  const second = await tools.biq_market_brief.execute({}, opts);
  assert.equal(second.error.code, "BUDGET_EXCEEDED");
  assert.equal(biq.calls.filter((c) => c.signature).length, 1);
});

test("parallel calls cannot overspend the budget", async () => {
  const biq = fakeBiq();
  const tools = createBiqTools({ signer: throwawaySigner(), fetch: biq.fetch, budgetUsd: 0.02 });
  const results = await Promise.all([1, 2, 3, 4].map(() => tools.biq_market_brief.execute({}, opts)));
  assert.equal(results.filter((r) => r.ok).length, 2);
  assert.equal(results.filter((r) => r.error?.code === "BUDGET_EXCEEDED").length, 2);
});

test("upstream 503 is UPSTREAM_ERROR, retryable, not charged, budget released", async () => {
  const biq = fakeBiq({ paid: () => new Response("stale data", { status: 503 }) });
  const r = await createBiqTools({ signer: throwawaySigner(), fetch: biq.fetch }).biq_market_brief.execute({}, opts);
  assert.equal(r.error.code, "UPSTREAM_ERROR");
  assert.equal(r.error.retryable, true);
  assert.equal(r.error.charged, false);
  assert.equal(r.budget.spentUsd, 0);
});

test("a rejected payment (402 after paying) is PAYMENT_REJECTED", async () => {
  const biq = fakeBiq({
    paid: () =>
      new Response(JSON.stringify({ error: "insufficient_funds" }), {
        status: 402,
        headers: { "payment-required": b64({ x402Version: 2, error: "insufficient_funds", accepts: accepts() }) },
      }),
  });
  const r = await createBiqTools({ signer: throwawaySigner(), fetch: biq.fetch }).biq_market_brief.execute({}, opts);
  assert.equal(r.error.code, "PAYMENT_REJECTED");
  assert.match(r.error.message, /insufficient_funds/);
  assert.equal(r.budget.spentUsd, 0);
});

test("network failure is NETWORK_ERROR and retryable", async () => {
  const fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const r = await createBiqTools({ signer: throwawaySigner(), fetch }).biq_market_brief.execute({}, opts);
  assert.equal(r.error.code, "NETWORK_ERROR");
  assert.equal(r.error.retryable, true);
});

test("event-risk passes days and minImportance as query params", async () => {
  const biq = fakeBiq({ challenge: accepts({ amount: "50000" }) });
  const r = await createBiqTools({ signer: throwawaySigner(), fetch: biq.fetch }).biq_event_risk.execute({ days: 3, minImportance: 2 }, opts);
  assert.equal(r.ok, true);
  const u = new URL(biq.calls[0].url);
  assert.equal(u.pathname, "/api/x402/v1/event-risk");
  assert.equal(u.searchParams.get("days"), "3");
  assert.equal(u.searchParams.get("minImportance"), "2");
});

test("throwOnError: true throws a BiqToolError with a code", async () => {
  const biq = fakeBiq();
  await assert.rejects(createBiqTools({ fetch: biq.fetch, throwOnError: true }).biq_market_brief.execute({}, opts), (e) => e.name === "BiqToolError" && e.code === "NO_WALLET");
});
