import { wrapFetchWithSIWx } from "@x402/extensions/sign-in-with-x";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { BASE_NETWORK } from "./catalog.js";
import { checkAccepts } from "./payment.js";

/**
 * Sipiteno Sign-or-Stop (https://sipiteno.com/api/x402/sign-or-stop).
 * DISCLOSURE: Sign-or-Stop is run by Sipiteno Ltd, the authors of this repository.
 */
export const SIGN_OR_STOP_URL = "https://sipiteno.com/api/x402/sign-or-stop";
export const SIGN_OR_STOP_PAY_TO = "0xe30f9cf88d8Aa89b7265685318a7ab085D8e4b85";

/**
 * The EIP-712 message an x402 "exact" EVM payment asks the wallet to sign
 * (EIP-3009 TransferWithAuthorization). The nonce here is a placeholder: the
 * guard checks what would be authorised (token, recipient, amount, expiry),
 * not the final signature.
 */
export function transferAuthorizationPreview(requirement, from, nowSec = Math.floor(Date.now() / 1000)) {
  const chainId = Number(String(requirement.network).split(":")[1]);
  return {
    domain: {
      name: requirement.extra?.name ?? "USD Coin",
      version: requirement.extra?.version ?? "2",
      chainId,
      verifyingContract: requirement.asset,
    },
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from,
      to: requirement.payTo,
      value: String(requirement.amount),
      validAfter: "0",
      validBefore: String(nowSec + Number(requirement.maxTimeoutSeconds || 300)),
      nonce: "0x" + "00".repeat(32),
    },
  };
}

/**
 * Optional pre-pay guard: before the wallet signs a payment, ask Sign-or-Stop
 * for an allow / warn / block verdict on exactly what is about to be signed.
 *
 * mode "free": uses Sign-or-Stop's free tier (Sign-In-With-X, 20 checks per
 *   wallet per UTC day). The wallet signs a login message only; no funds move.
 * mode "paid": pays Sign-or-Stop $0.01 USDC on Base per check (to Sipiteno).
 *
 * @param {object} opts
 * @param {import("viem").LocalAccount} opts.signer
 * @param {"free" | "paid"} [opts.mode="free"]
 * @param {"block" | "allow"} [opts.onUnavailable="block"] what to do when no verdict comes back
 * @param {Array<"warn" | "block">} [opts.stopOn=["block"]] verdicts that stop the payment
 * @param {typeof fetch} [opts.fetch]
 * @param {number} [opts.timeoutMs=20000]
 * @param {string} [opts.url]
 */
export function signOrStopGuard(opts = {}) {
  const {
    signer,
    mode = "free",
    onUnavailable = "block",
    stopOn = ["block"],
    fetch: fetchImpl = globalThis.fetch,
    timeoutMs = 20_000,
    url = SIGN_OR_STOP_URL,
  } = opts;
  if (!signer) throw new Error("signOrStopGuard needs a signer (viem account).");
  if (mode !== "free" && mode !== "paid") throw new Error('mode must be "free" or "paid"');

  let guardedFetch;
  if (mode === "free") {
    guardedFetch = wrapFetchWithSIWx(fetchImpl, signer);
  } else {
    const client = new x402Client();
    client.register(BASE_NETWORK, new ExactEvmScheme(signer));
    client.setSpendControls(false);
    client.registerPolicy((_v, reqs) => {
      const r = checkAccepts(reqs, { allowedPayTo: [SIGN_OR_STOP_PAY_TO], maxAtomic: 10_000n });
      return r.ok ? [r.requirement] : [];
    });
    guardedFetch = wrapFetchWithPayment(fetchImpl, client);
  }

  const unavailable = (reason) =>
    onUnavailable === "allow"
      ? { allow: true, unavailable: true, verdict: null, reason }
      : { allow: false, unavailable: true, verdict: null, reason };

  return async function guard({ requirement, payer }) {
    const body = JSON.stringify({ typed_data: transferAuthorizationPreview(requirement, payer), from: payer });
    let res;
    try {
      res = await guardedFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      return unavailable(`Sign-or-Stop request failed: ${String(e?.message || e)}`);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {}
    if (!res.ok || !data || !data.verdict) {
      const why = data?.error ? String(data.error) : `HTTP ${res.status}`;
      return unavailable(`Sign-or-Stop gave no verdict (${why})`);
    }
    const stop = stopOn.includes(data.verdict);
    return {
      allow: !stop,
      unavailable: false,
      verdict: data.verdict,
      riskScore: data.risk_score ?? null,
      reason: data.summary || (data.reasons || []).join("; ") || data.verdict,
      reasons: data.reasons || [],
      source: "Sipiteno Sign-or-Stop",
    };
  };
}
