import { tool } from "ai";
import { z } from "zod";
import { BIQ_BASE_URL, BIQ_RESOURCES } from "./catalog.js";
import { BiqToolError } from "./errors.js";
import { createPayer } from "./payment.js";
import { assessTradeWindow } from "./trade-window.js";

/**
 * Blockchain IQ x402 resources as Vercel AI SDK tools.
 *
 * @param {object} [opts]
 * @param {import("viem").LocalAccount} [opts.signer] wallet with USDC on Base; without it only the free tool works
 * @param {number} [opts.budgetUsd=0.25] lifetime spend cap for this tool set
 * @param {Function} [opts.guard] optional pre-pay guard, e.g. signOrStopGuard({ signer })
 * @param {boolean} [opts.throwOnError=false] throw BiqToolError instead of returning { ok:false, error }
 * @param {string} [opts.baseUrl]
 * @param {typeof fetch} [opts.fetch]
 * @param {(receipt: object) => void} [opts.onPayment]
 * @param {number} [opts.timeoutMs]
 */
export function createBiqTools(opts = {}) {
  const { throwOnError = false, baseUrl = BIQ_BASE_URL } = opts;
  const payer = opts.payer ?? createPayer(opts);

  const call = async (resource, query, signal) => {
    const u = new URL(baseUrl + resource.path);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    const r = await payer.get(u.toString(), { maxUsd: resource.maxUsd, signal });
    const { source, disclaimer, terms, data, ...rest } = r.body || {};
    return { data: data ?? r.body, meta: { source, disclaimer, terms, ...rest }, payment: r.payment, guard: r.guard };
  };

  const run = (fn) => async (input, options) => {
    try {
      return { ok: true, ...(await fn(input || {}, options?.abortSignal)), budget: payer.spent() };
    } catch (e) {
      if (throwOnError) throw e;
      const error = e instanceof BiqToolError ? e.toJSON() : { code: "UNEXPECTED", message: String(e?.message || e), retryable: false, charged: false };
      return { ok: false, error, budget: payer.spent() };
    }
  };

  return {
    biq_free_sample: tool({
      description:
        "Free, no payment: Bitcoin network activity for the latest UTC day (transactions, active addresses, fees in BTC) from Blockchain IQ. Use it to test the integration.",
      inputSchema: z.object({}),
      execute: run((_i, signal) => call(BIQ_RESOURCES.sample, {}, signal)),
    }),

    biq_market_brief: tool({
      description:
        "Paid ($0.01 USDC on Base via x402). Blockchain IQ market brief: BTC, ETH, SOL and XRP price with 24h/7d/30d moves, scheduled market-moving events in the next 48h, and short risk flags. Good first call in a trading or research loop.",
      inputSchema: z.object({}),
      execute: run((_i, signal) => call(BIQ_RESOURCES.brief, {}, signal)),
    }),

    biq_event_risk: tool({
      description:
        "Paid ($0.05 USDC on Base via x402). Scheduled market-moving events (US data releases, FOMC/ECB/BoJ, Treasury auctions, crypto and regulatory dates) for the next N days, each with importance 1-3 and an official source.",
      inputSchema: z.object({
        days: z.number().int().min(1).max(90).optional().describe("Window length in days, default 7"),
        minImportance: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe("Lowest importance to include, default 1"),
      }),
      execute: run((i, signal) => call(BIQ_RESOURCES.eventRisk, { days: i.days, minImportance: i.minImportance }, signal)),
    }),

    biq_stablecoins: tool({
      description:
        "Paid ($0.02 USDC on Base via x402). Circle USDC and EURC supply, 1/7/30-day supply change, net issuance, pause state and blacklist counts per chain.",
      inputSchema: z.object({}),
      execute: run((_i, signal) => call(BIQ_RESOURCES.stablecoins, {}, signal)),
    }),

    biq_x402_market: tool({
      description:
        "Paid ($0.02 USDC on Base via x402). Blockchain IQ x402 Conformance Index: top x402 sellers ranked by grade, with uptime, price range and 30-day payers and calls.",
      inputSchema: z.object({}),
      execute: run((_i, signal) => call(BIQ_RESOURCES.x402Market, {}, signal)),
    }),

    biq_trade_window: tool({
      description:
        "Paid ($0.01 USDC on Base via x402, one market-brief call). Answers 'is this a sensible moment to place a trade or rebalance?': returns clear / caution / wait with reasons, based on top-importance scheduled events and large 24h moves. Scheduling heuristic, not investment advice.",
      inputSchema: z.object({
        horizonHours: z.number().min(1).max(48).optional().describe("Look-ahead for events, default 24 (the brief covers 48h)"),
        bufferHours: z.number().min(0).max(12).optional().describe("A top event this close means wait, default 2"),
        minImportance: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe("Events at or above this importance count, default 3"),
        bigMovePct: z.number().min(0.1).max(100).optional().describe("Absolute 24h move that adds caution, default 5"),
      }),
      execute: run(async (i, signal) => {
        const r = await call(BIQ_RESOURCES.brief, {}, signal);
        return { data: assessTradeWindow(r.data, i), meta: r.meta, payment: r.payment, guard: r.guard };
      }),
    }),
  };
}
