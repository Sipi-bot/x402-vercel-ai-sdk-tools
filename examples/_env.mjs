// Loads ./.env (KEY=value lines) if present, without overriding real env vars.
// Returns a viem account from AGENT_PRIVATE_KEY, or null. Never prints the key.
import { readFileSync, existsSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";

export function loadEnv(path = ".env") {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    const value = m[2].replace(/^["']|["']$/g, "");
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

export function accountFromEnv() {
  loadEnv();
  let pk = (process.env.AGENT_PRIVATE_KEY || "").trim();
  if (!pk) return null;
  if (!pk.startsWith("0x")) pk = "0x" + pk;
  if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) {
    console.error("AGENT_PRIVATE_KEY is set but is not a 32-byte hex private key.");
    process.exit(2);
  }
  return privateKeyToAccount(pk);
}
