// Free call, no wallet needed: checks that the tools can reach Blockchain IQ.
import { createBiqTools } from "../src/index.js";

const tools = createBiqTools();
const r = await tools.biq_free_sample.execute({}, { toolCallId: "sample", messages: [] });
if (!r.ok) {
  console.error("Free sample failed:", r.error);
  process.exit(1);
}
const d = r.data;
console.log(`Blockchain IQ free sample (${d.title}, ${d.asOf}): ${d.transactions?.value} transactions, ${d.activeAddresses?.value} active addresses, ${d.fees?.value} BTC fees.`);
console.log("OK: the integration reaches Blockchain IQ. Next: npm run price, then npm run paid-call.");
