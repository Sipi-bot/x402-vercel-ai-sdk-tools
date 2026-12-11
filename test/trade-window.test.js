import { test } from "node:test";
import assert from "node:assert/strict";
import { assessTradeWindow, easternToUtc, createBiqTools } from "../src/index.js";
import { BRIEF, fakeBiq, throwawaySigner, opts } from "./helpers.js";

test("easternToUtc handles winter (EST) and summer (EDT)", () => {
  assert.equal(easternToUtc("2026-12-11", "08:30").toISOString(), "2026-12-11T13:30:00.000Z");
  assert.equal(easternToUtc("2026-07-15", "08:30").toISOString(), "2026-07-15T12:30:00.000Z");
});

test("wait when a top event is inside the buffer", () => {
  const w = assessTradeWindow(BRIEF, { now: new Date("2026-12-11T12:30:00Z") }); // CPI in 60 min
  assert.equal(w.window, "wait");
  assert.match(w.reasons[0], /US CPI in 60 min/);
  assert.equal(w.nextEvent.atUtc, "2026-12-11T13:30:00.000Z");
});

test("caution when a top event is later in the horizon", () => {
  const w = assessTradeWindow(BRIEF, { now: new Date("2026-12-11T03:30:00Z") }); // CPI in 10h
  assert.equal(w.window, "caution");
});

test("clear when nothing important is coming and moves are small", () => {
  const w = assessTradeWindow(BRIEF, { now: new Date("2026-12-12T03:30:00Z") });
  assert.equal(w.window, "clear");
  assert.equal(w.nextEvent, null);
});

test("a big 24h move adds caution", () => {
  const brief = { ...BRIEF, events: [], coins: [{ symbol: "sol", price: 200, change24h: -7.5 }] };
  const w = assessTradeWindow(brief, { now: new Date("2026-12-11T00:00:00Z") });
  assert.equal(w.window, "caution");
  assert.match(w.reasons.join(" "), /SOL moved -7.5%/);
});

test("biq_trade_window tool pays once for the brief and returns a verdict", async () => {
  const biq = fakeBiq();
  const r = await createBiqTools({ signer: throwawaySigner(), fetch: biq.fetch }).biq_trade_window.execute({ horizonHours: 48 }, opts);
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.ok(["clear", "caution", "wait"].includes(r.data.window));
  assert.equal(r.payment.amountUsd, 0.01);
  assert.equal(biq.calls.filter((c) => c.signature).length, 1);
  assert.equal(new URL(biq.calls[0].url).pathname, "/api/x402/v1/brief");
});
