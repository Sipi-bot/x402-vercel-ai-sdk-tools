import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { BIQ_PAY_TO_BASE, BASE_USDC } from "../src/catalog.js";

export const throwawaySigner = () => privateKeyToAccount(generatePrivateKey());
export const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
export const unb64 = (s) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));
export const FAKE_TX = "0x" + "ab".repeat(32);

export function accepts({ amount = "10000", payTo = BIQ_PAY_TO_BASE, network = "eip155:8453", asset = BASE_USDC } = {}) {
  return [
    { scheme: "exact", network, amount, asset, payTo, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } },
    { scheme: "exact", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", amount, asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", payTo: "HJF8qQWbgwHM3yzVSnsGDupTaZ2mfpjwwyzUfgqwvZUu", maxTimeoutSeconds: 300, extra: {} },
  ];
}

export const BRIEF = {
  asOf: "2026-12-11T07:00:00.000Z",
  coins: [
    { coinId: "bitcoin", symbol: "btc", price: 90000, change24h: 1.2, change7d: 3, change30d: -2, marketCapRank: 1, priceSource: "biq" },
    { coinId: "ethereum", symbol: "eth", price: 3100, change24h: -0.8, change7d: 1, change30d: 4, marketCapRank: 2, priceSource: "biq" },
  ],
  events: [{ date: "2026-12-11", time: "08:30", title: "US CPI", category: "Macro", importance: 3 }],
  flags: ["1 high-importance event in the next 48h: US CPI (2026-12-11 08:30 ET)"],
};

/**
 * A fake Blockchain IQ. `paid(req)` decides the reply once a PAYMENT-SIGNATURE arrives.
 * Records every request so tests can assert what was (not) signed.
 */
export function fakeBiq({ challenge = accepts(), paid, free } = {}) {
  const calls = [];
  const fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const sig = req.headers.get("payment-signature");
    calls.push({ url: req.url, signature: sig ? unb64(sig) : null });
    const path = new URL(req.url).pathname;
    if (free && path.endsWith("/sample")) return Response.json(free);
    if (!sig) {
      return new Response(JSON.stringify({ error: "Payment required" }), {
        status: 402,
        headers: { "content-type": "application/json", "payment-required": b64({ x402Version: 2, error: "Payment required", resource: { url: req.url }, accepts: challenge }) },
      });
    }
    if (paid) return paid(req, unb64(sig));
    return new Response(JSON.stringify({ source: "Blockchain IQ", disclaimer: "Market data and analysis, not investment advice.", data: BRIEF }), {
      status: 200,
      headers: { "content-type": "application/json", "payment-response": b64({ success: true, transaction: FAKE_TX, network: "eip155:8453", payer: unb64(sig).payload.authorization.from }) },
    });
  };
  return { fetch, calls };
}

export const opts = { toolCallId: "t", messages: [] };
