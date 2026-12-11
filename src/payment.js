import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { BASE_NETWORK, BASE_USDC, BIQ_PAY_TO_BASE, atomicToUsd, usdToAtomic } from "./catalog.js";
import { BiqToolError, ERROR_CODES } from "./errors.js";

const lower = (s) => String(s || "").toLowerCase();

/**
 * Pick the one payment option we are willing to sign: exact USDC on Base to an
 * allow-listed payTo. Returns { ok, requirement } or { ok:false, code, message }.
 */
export function checkAccepts(accepts, { allowedPayTo, maxAtomic }) {
  const list = Array.isArray(accepts) ? accepts : [];
  const base = list.filter(
    (a) => a && a.scheme === "exact" && a.network === BASE_NETWORK && lower(a.asset) === lower(BASE_USDC),
  );
  if (base.length === 0) {
    return {
      ok: false,
      code: ERROR_CODES.UNSUPPORTED_PAYMENT,
      message: "The 402 offered no exact USDC payment on Base, the only rail this tool signs.",
    };
  }
  const allowed = new Set(allowedPayTo.map(lower));
  const trusted = base.filter((a) => allowed.has(lower(a.payTo)));
  if (trusted.length === 0) {
    return {
      ok: false,
      code: ERROR_CODES.PAYTO_NOT_ALLOWED,
      message: `The 402 asked to pay ${base[0].payTo}, which is not on the allow-list (${allowedPayTo.join(", ")}). Nothing was signed.`,
    };
  }
  const req = trusted[0];
  let amount;
  try {
    amount = BigInt(req.amount);
  } catch {
    return { ok: false, code: ERROR_CODES.UNSUPPORTED_PAYMENT, message: `The 402 amount "${req.amount}" is not an integer.` };
  }
  if (amount <= 0n) {
    return { ok: false, code: ERROR_CODES.UNSUPPORTED_PAYMENT, message: "The 402 amount must be positive." };
  }
  if (amount > maxAtomic) {
    return {
      ok: false,
      code: ERROR_CODES.PRICE_ABOVE_CAP,
      message: `The 402 asked for $${atomicToUsd(amount)} but this tool is capped at $${atomicToUsd(maxAtomic)}. Nothing was signed.`,
    };
  }
  return { ok: true, requirement: req, amount };
}

/**
 * A small x402 buyer for Blockchain IQ with hard limits.
 *
 * @param {object} opts
 * @param {import("viem").LocalAccount | undefined} opts.signer viem account that holds USDC on Base
 * @param {number} [opts.budgetUsd=0.25] most this payer will spend in its lifetime (all tools together)
 * @param {string[]} [opts.allowedPayTo] payTo addresses we accept (default: Blockchain IQ's Base payTo)
 * @param {(ctx: GuardContext) => Promise<GuardVerdict>} [opts.guard] optional pre-pay check
 * @param {typeof fetch} [opts.fetch]
 * @param {number} [opts.timeoutMs=30000]
 * @param {(receipt: object) => void} [opts.onPayment] called once per settled payment
 */
export function createPayer(opts = {}) {
  const {
    signer,
    budgetUsd = 0.25,
    allowedPayTo = [BIQ_PAY_TO_BASE],
    guard,
    fetch: fetchImpl = globalThis.fetch,
    timeoutMs = 30_000,
    onPayment,
  } = opts;
  const budgetAtomic = usdToAtomic(budgetUsd);
  let committed = 0n; // settled or in flight

  const spent = () => ({ spentUsd: atomicToUsd(committed), budgetUsd, remainingUsd: atomicToUsd(budgetAtomic - committed) });

  /**
   * GET a Blockchain IQ URL, paying once if it answers 402.
   * @returns {Promise<{ status: number, body: any, payment: object | null, guard: object | null }>}
   */
  async function get(url, { maxUsd, signal } = {}) {
    const maxAtomic = usdToAtomic(maxUsd ?? 0);
    const ctx = { abort: null, reserved: 0n, guard: null };

    const timeout = AbortSignal.timeout(timeoutMs);
    const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const init = { method: "GET", headers: { accept: "application/json" }, signal: sig };

    let doFetch = fetchImpl;
    if (signer && maxAtomic > 0n) {
      const client = new x402Client();
      client.register(BASE_NETWORK, new ExactEvmScheme(signer));
      // Our own checks below are stricter than the library default ($1 cap).
      client.setSpendControls(false);
      client.registerPolicy((_v, reqs) => {
        const r = checkAccepts(reqs, { allowedPayTo, maxAtomic });
        if (!r.ok) {
          ctx.abort = r;
          return [];
        }
        return [r.requirement];
      });
      client.onBeforePaymentCreation(async ({ selectedRequirements: req, paymentRequired }) => {
        const amount = BigInt(req.amount);
        if (committed + amount > budgetAtomic) {
          ctx.abort = {
            code: ERROR_CODES.BUDGET_EXCEEDED,
            message: `Paying $${atomicToUsd(amount)} would exceed the session budget ($${atomicToUsd(committed)} of $${budgetUsd} used). Nothing was signed.`,
          };
          return { abort: true, reason: ctx.abort.code };
        }
        if (guard) {
          let verdict;
          try {
            verdict = await guard({ requirement: req, resource: paymentRequired.resource, payer: signer.address });
          } catch (e) {
            verdict = { allow: false, unavailable: true, reason: String(e?.message || e) };
          }
          ctx.guard = verdict;
          if (!verdict.allow) {
            ctx.abort = verdict.unavailable
              ? { code: ERROR_CODES.GUARD_UNAVAILABLE, message: `Pre-pay guard gave no verdict (${verdict.reason}). Nothing was signed.` }
              : { code: ERROR_CODES.GUARD_BLOCKED, message: `Pre-pay guard said do not sign: ${verdict.reason}. Nothing was signed.` };
            return { abort: true, reason: ctx.abort.code };
          }
        }
        committed += amount; // reserve before signing so parallel calls cannot overspend
        ctx.reserved = amount;
      });
      doFetch = wrapFetchWithPayment(fetchImpl, client);
    }

    const release = () => {
      committed -= ctx.reserved;
      ctx.reserved = 0n;
    };

    let res;
    try {
      res = await doFetch(url, init);
    } catch (e) {
      release();
      if (ctx.abort) throw new BiqToolError(ctx.abort.code, ctx.abort.message, { details: ctx.guard ?? undefined });
      const msg = String(e?.message || e);
      if (/no.*(payment requirements|matching)|unsupported/i.test(msg)) {
        throw new BiqToolError(ERROR_CODES.UNSUPPORTED_PAYMENT, `No acceptable payment option: ${msg}`);
      }
      const timedOut = e?.name === "TimeoutError" || /timeout|aborted/i.test(msg);
      throw new BiqToolError(ERROR_CODES.NETWORK_ERROR, timedOut ? `Request timed out after ${timeoutMs} ms.` : `Network error: ${msg}`, {
        retryable: true,
      });
    }

    // Settlement proof, if any.
    let payment = null;
    const header = res.headers.get("payment-response") || res.headers.get("x-payment-response");
    if (header) {
      try {
        const settle = decodePaymentResponseHeader(header);
        payment = {
          success: settle.success !== false,
          transaction: settle.transaction || null,
          network: settle.network || BASE_NETWORK,
          payer: settle.payer || signer?.address || null,
          amountUsd: atomicToUsd(ctx.reserved),
          explorer: settle.transaction ? `https://basescan.org/tx/${settle.transaction}` : null,
        };
      } catch {
        payment = { success: false, transaction: null, note: "unreadable PAYMENT-RESPONSE header" };
      }
    }

    if (res.status === 402) {
      release();
      let reason = "";
      try {
        const hdr = res.headers.get("payment-required");
        const pr = hdr ? JSON.parse(Buffer.from(hdr, "base64").toString("utf8")) : null;
        if (pr?.error) reason = ` Server said: ${pr.error}`;
      } catch {}
      if (!reason) {
        try {
          const body = await res.json();
          if (body?.error) reason = ` Server said: ${typeof body.error === "string" ? body.error : JSON.stringify(body.error)}`;
        } catch {}
      }
      if (!signer) {
        throw new BiqToolError(ERROR_CODES.NO_WALLET, "This resource is paid. Pass a viem account (e.g. from AGENT_PRIVATE_KEY) holding a little USDC on Base.");
      }
      throw new BiqToolError(ERROR_CODES.PAYMENT_REJECTED, `Payment was not accepted.${reason}`, { status: 402, retryable: false });
    }

    if (!res.ok) {
      release();
      let detail = "";
      try {
        detail = (await res.text()).slice(0, 300);
      } catch {}
      throw new BiqToolError(ERROR_CODES.UPSTREAM_ERROR, `Blockchain IQ answered HTTP ${res.status}. Errors are not charged.${detail ? " " + detail : ""}`, {
        status: res.status,
        retryable: res.status === 429 || res.status >= 500,
      });
    }

    if (ctx.reserved > 0n && !(payment && payment.success)) {
      // 200 without a settlement header: x402 servers settle before answering, so treat as unconfirmed.
      payment = payment || { success: false, transaction: null, amountUsd: atomicToUsd(ctx.reserved), note: "no PAYMENT-RESPONSE header" };
    }
    if (payment && payment.success && onPayment) {
      try {
        onPayment({ url, ...payment });
      } catch {}
    }

    let body;
    try {
      body = await res.json();
    } catch {
      throw new BiqToolError(ERROR_CODES.INVALID_RESPONSE, "Blockchain IQ returned a body that is not JSON.", { charged: Boolean(payment?.success) });
    }
    return { status: res.status, body, payment, guard: ctx.guard };
  }

  return { get, spent, address: signer?.address ?? null };
}
