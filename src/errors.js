/**
 * Every failure a tool can report. Codes are stable so an agent (or your code)
 * can branch on them. `charged` tells you whether money may have moved.
 */
export const ERROR_CODES = Object.freeze({
  NO_WALLET: "NO_WALLET", // paid tool called without a signer
  PRICE_ABOVE_CAP: "PRICE_ABOVE_CAP", // the 402 asked for more than this tool allows
  PAYTO_NOT_ALLOWED: "PAYTO_NOT_ALLOWED", // the 402 asked us to pay an unknown address
  UNSUPPORTED_PAYMENT: "UNSUPPORTED_PAYMENT", // no Base USDC "exact" option in the 402
  BUDGET_EXCEEDED: "BUDGET_EXCEEDED", // this payment would go over the session budget
  GUARD_BLOCKED: "GUARD_BLOCKED", // the optional pre-pay guard said do not sign
  GUARD_UNAVAILABLE: "GUARD_UNAVAILABLE", // the guard could not give a verdict
  PAYMENT_REJECTED: "PAYMENT_REJECTED", // we paid, the server still answered 402
  UPSTREAM_ERROR: "UPSTREAM_ERROR", // HTTP 4xx/5xx from Blockchain IQ (never charged)
  NETWORK_ERROR: "NETWORK_ERROR", // fetch failed or timed out
  INVALID_RESPONSE: "INVALID_RESPONSE", // 200 but the body was not JSON
});

export class BiqToolError extends Error {
  /**
   * @param {string} code one of ERROR_CODES
   * @param {string} message human readable, safe to show to a model
   * @param {{ retryable?: boolean, charged?: boolean, status?: number, details?: unknown }} [extra]
   */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "BiqToolError";
    this.code = code;
    this.retryable = Boolean(extra.retryable);
    this.charged = Boolean(extra.charged);
    if (extra.status !== undefined) this.status = extra.status;
    if (extra.details !== undefined) this.details = extra.details;
  }

  toJSON() {
    const out = { code: this.code, message: this.message, retryable: this.retryable, charged: this.charged };
    if (this.status !== undefined) out.status = this.status;
    if (this.details !== undefined) out.details = this.details;
    return out;
  }
}
