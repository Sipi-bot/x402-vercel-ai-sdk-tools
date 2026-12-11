// A Vercel AI SDK agent that decides for itself which Blockchain IQ tools to buy.
// Needs a model: set AI_GATEWAY_API_KEY (Vercel AI Gateway) and optionally MODEL
// (default "openai/gpt-5-mini"), plus AGENT_PRIVATE_KEY for the paid tools.
import { generateText, stepCountIs } from "ai";
import { createBiqTools } from "../src/index.js";
import { accountFromEnv, loadEnv } from "./_env.mjs";

loadEnv();
if (!process.env.AI_GATEWAY_API_KEY) {
  console.error("Set AI_GATEWAY_API_KEY to run the agent example (npm run paid-call needs no model).");
  process.exit(2);
}
const signer = accountFromEnv();
const tools = createBiqTools({ signer: signer ?? undefined, budgetUsd: 0.1 });

const { text, steps } = await generateText({
  model: process.env.MODEL || "openai/gpt-5-mini",
  tools,
  stopWhen: stepCountIs(5),
  prompt:
    "I want to rebalance a small BTC/ETH position today. Is the next 24 hours a sensible window? " +
    "Use the cheapest tool that answers it, then explain in three short lines.",
});

for (const step of steps) for (const c of step.toolCalls) console.log(`tool: ${c.toolName}`);
const paid = steps.flatMap((s) => s.toolResults).map((t) => t.output?.payment).filter(Boolean);
for (const p of paid) console.log(`paid $${p.amountUsd}, tx ${p.transaction}`);
console.log("\n" + text);
