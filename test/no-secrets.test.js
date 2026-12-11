import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Fails if anything in the repo looks like a committed private key or API key.
const SKIP = new Set(["node_modules", ".git"]);
function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    if (SKIP.has(n)) return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

test("no private keys or API keys in the repository", () => {
  const offenders = [];
  for (const f of files(".")) {
    if (f.endsWith("package-lock.json")) continue;
    const text = readFileSync(f, "utf8");
    if (/PRIVATE_KEY\s*=\s*["']?(0x)?[0-9a-fA-F]{64}/.test(text)) offenders.push(`${f}: private key assignment`);
    if (/["'`]0x[0-9a-fA-F]{64}["'`]/.test(text) && !/test\//.test(f)) offenders.push(`${f}: 32-byte hex literal`);
    if (/(sk-[A-Za-z0-9]{20,}|vck_[A-Za-z0-9]{20,})/.test(text)) offenders.push(`${f}: API key`);
  }
  assert.deepEqual(offenders, []);
});
