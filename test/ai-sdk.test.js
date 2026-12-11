import { test } from "node:test";
import assert from "node:assert/strict";
import { generateText, stepCountIs } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createBiqTools } from "../src/index.js";
import { fakeBiq, throwawaySigner, FAKE_TX } from "./helpers.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

test("works inside generateText: the model calls a paid tool and gets data + tx hash back", async () => {
  const biq = fakeBiq();
  const tools = createBiqTools({ signer: throwawaySigner(), fetch: biq.fetch });
  let turn = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      turn += 1;
      if (turn === 1) {
        return {
          content: [{ type: "tool-call", toolCallId: "c1", toolName: "biq_trade_window", input: JSON.stringify({ horizonHours: 24 }) }],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage,
          warnings: [],
        };
      }
      return { content: [{ type: "text", text: "done" }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] };
    },
  });
  const { steps, text } = await generateText({ model, tools, prompt: "Is now a good time?", stopWhen: stepCountIs(3) });
  assert.equal(text, "done");
  const result = steps[0].toolResults[0];
  assert.equal(result.toolName, "biq_trade_window");
  assert.equal(result.output.ok, true);
  assert.equal(result.output.payment.transaction, FAKE_TX);
});
