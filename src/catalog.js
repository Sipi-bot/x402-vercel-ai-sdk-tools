/**
 * Blockchain IQ x402 resources exposed as tools. Prices come from the free
 * catalog (https://www.blockchainiq.co/api/x402/v1); `maxUsd` is the most a
 * tool will ever pay for one call. If Blockchain IQ raises a price above it,
 * the tool refuses (PRICE_ABOVE_CAP) instead of silently paying more.
 */
export const BIQ_BASE_URL = "https://www.blockchainiq.co/api/x402/v1";

/** Blockchain IQ's Base payTo, as published in the catalog's paymentRails and its agent index. */
export const BIQ_PAY_TO_BASE = "0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e";

export const BASE_NETWORK = "eip155:8453";
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const USDC_DECIMALS = 6;

export const BIQ_RESOURCES = Object.freeze({
  sample: { path: "/sample", maxUsd: 0, paid: false },
  brief: { path: "/brief", maxUsd: 0.01, paid: true },
  eventRisk: { path: "/event-risk", maxUsd: 0.05, paid: true },
  stablecoins: { path: "/stablecoins", maxUsd: 0.02, paid: true },
  x402Market: { path: "/x402-market", maxUsd: 0.02, paid: true },
});

/** Dollars to USDC atomic units (6 decimals), without float drift. */
export function usdToAtomic(usd) {
  return BigInt(Math.round(Number(usd) * 10 ** USDC_DECIMALS));
}

export function atomicToUsd(atomic) {
  return Number(BigInt(atomic)) / 10 ** USDC_DECIMALS;
}
