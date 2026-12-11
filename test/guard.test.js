import { test } from "node:test";
import assert from "node:assert/strict";
import { createBiqTools, signOrStopGuard, transferAuthorizationPreview, SIGN_OR_STOP_URL } from "../src/index.js";
import { fakeBiq, throwawaySigner, opts, accepts, b64 } from "./helpers.js";

// Routes Sign-or-Stop requests to `sos`, everything else to the fake Blockchain IQ.
function withSos(biq, sos) {
  const seen = [];
  const fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    if (req.url.startsWith(SIGN_OR_STOP_URL)) {
      const body = req.method === "POST" ? await req.clone().json() : null;
      seen.push({ body, siwx: req.headers.get("sign-in-with-x") });
      return sos(req, body);
    }
    return biq.fetch(req);
  };
  return { fetch, seen };
}

const verdict = (v, extra = {}) => Response.json({ verdict: v, advice: v === "block" ? "do not sign" : "ok", risk_score: v === "block" ? 90 : 5, summary: `verdict ${v}`, reasons: [], kind: "signature", flags: [], rules_version: "test", checked_at: "2026-12-11T00:00:00Z", ...extra });

test("transferAuthorizationPreview mirrors the EIP-3009 message a payment signs", () => {
  const req = accepts()[0];
  const td = transferAuthorizationPreview(req, "0x1111111111111111111111111111111111111111", 1000);
  assert.equal(td.primaryType, "TransferWithAuthorization");
  assert.equal(td.domain.chainId, 8453);
  assert.equal(td.domain.verifyingContract, req.asset);
  assert.equal(td.message.to, req.payTo);
  assert.equal(td.message.value, "10000");
  assert.equal(td.message.validBefore, "1300");
});

test("guard 'allow' lets the payment through and reports the verdict", async () => {
  const signer = throwawaySigner();
  const biq = fakeBiq();
  const net = withSos(biq, () => verdict("allow"));
  const guard = signOrStopGuard({ signer, fetch: net.fetch, mode: "free" });
  const r = await createBiqTools({ signer, fetch: net.fetch, guard }).biq_market_brief.execute({}, opts);
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.guard.verdict, "allow");
  assert.equal(net.seen[0].body.typed_data.message.to, accepts()[0].payTo);
  assert.equal(net.seen[0].body.from.toLowerCase(), signer.address.toLowerCase());
});

test("guard 'block' stops the payment before anything is signed", async () => {
  const signer = throwawaySigner();
  const biq = fakeBiq();
  const net = withSos(biq, () => verdict("block"));
  const guard = signOrStopGuard({ signer, fetch: net.fetch });
  const r = await createBiqTools({ signer, fetch: net.fetch, guard }).biq_market_brief.execute({}, opts);
  assert.equal(r.error.code, "GUARD_BLOCKED");
  assert.ok(biq.calls.every((c) => c.signature === null));
  assert.equal(r.budget.spentUsd, 0);
});

test("stopOn ['warn','block'] also stops on warn", async () => {
  const signer = throwawaySigner();
  const biq = fakeBiq();
  const net = withSos(biq, () => verdict("warn"));
  const guard = signOrStopGuard({ signer, fetch: net.fetch, stopOn: ["warn", "block"] });
  const r = await createBiqTools({ signer, fetch: net.fetch, guard }).biq_market_brief.execute({}, opts);
  assert.equal(r.error.code, "GUARD_BLOCKED");
});

test("free mode answers the SIWX challenge (signs a login message, not a payment)", async () => {
  const signer = throwawaySigner();
  const biq = fakeBiq();
  const sos = (req) => {
    if (!req.headers.get("sign-in-with-x")) {
      const now = Date.now();
      const challenge = {
        x402Version: 2,
        error: "Payment required",
        resource: { url: SIGN_OR_STOP_URL },
        accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: accepts()[0].asset, payTo: "0xe30f9cf88d8Aa89b7265685318a7ab085D8e4b85", maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }],
        extensions: {
          "sign-in-with-x": {
            info: { domain: "sipiteno.com", uri: SIGN_OR_STOP_URL, statement: "Free verdict", version: "1", nonce: "abcdef0123456789", issuedAt: new Date(now).toISOString(), expirationTime: new Date(now + 300000).toISOString(), resources: [SIGN_OR_STOP_URL] },
            supportedChains: [{ chainId: "eip155:8453", type: "eip191" }],
          },
        },
      };
      return new Response(JSON.stringify(challenge), { status: 402, headers: { "payment-required": b64(challenge) } });
    }
    return verdict("allow");
  };
  const net = withSos(biq, sos);
  const guard = signOrStopGuard({ signer, fetch: net.fetch, mode: "free" });
  const r = await createBiqTools({ signer, fetch: net.fetch, guard }).biq_market_brief.execute({}, opts);
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.ok(net.seen.some((s) => s.siwx), "SIWX header was sent");
  assert.equal(r.guard.verdict, "allow");
});

test("guard unavailable: blocks by default, allows when onUnavailable='allow'", async () => {
  const signer = throwawaySigner();
  const down = () => new Response(JSON.stringify({ error: "free_tier_unavailable" }), { status: 402 });

  const biq1 = fakeBiq();
  const n1 = withSos(biq1, down);
  const r1 = await createBiqTools({ signer, fetch: n1.fetch, guard: signOrStopGuard({ signer, fetch: n1.fetch }) }).biq_market_brief.execute({}, opts);
  assert.equal(r1.error.code, "GUARD_UNAVAILABLE");
  assert.ok(biq1.calls.every((c) => c.signature === null));

  const biq2 = fakeBiq();
  const n2 = withSos(biq2, down);
  const r2 = await createBiqTools({ signer, fetch: n2.fetch, guard: signOrStopGuard({ signer, fetch: n2.fetch, onUnavailable: "allow" }) }).biq_market_brief.execute({}, opts);
  assert.equal(r2.ok, true);
  assert.equal(r2.guard.unavailable, true);
});
