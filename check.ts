// Run with: bun check.ts
import assert from "node:assert/strict";
import { Provider } from "@opencode/plugin";
import { toModel } from "./index";

const providerID = Provider.ID.make("neko-ai");
const model = toModel(providerID, {
  id: "deepseek-v4.1-flash",
  display_name: "Deepseek V4.1 Flash",
  context_window: 1_000_000,
  max_output_tokens: 32_767,
  capabilities: ["text", "vision"],
  efforts: ["low", "high", "max"],
  pricing: { input: "0.0050", output: "0.0210", cache_read: "0.00012" },
});

assert.equal(model.id, "deepseek-v4.1-flash");
assert.equal(model.name, "Deepseek V4.1 Flash");
assert.deepEqual(model.limit, { context: 1_000_000, output: 32_767 });
assert.deepEqual(model.capabilities.input, ["text", "image"]);
assert.deepEqual(
  model.variants.map((variant) => variant.id),
  ["low", "high", "max"],
);
assert.deepEqual(model.variants[1].settings, { reasoningEffort: "high" });
assert.deepEqual(model.compatibility, { reasoningField: "reasoning_content" });
assert.equal(model.cost.length, 1);
assert.equal(model.cost[0].input, 0.005);
assert.equal(model.cost[0].cache.read, 0.00012);

const bare = toModel(providerID, {
  id: "gpt-6-luna",
  max_output_tokens: null,
  efforts: [],
});

assert.equal(bare.name, "gpt-6-luna");
assert.equal(bare.limit.context, 200_000);
assert.equal(bare.limit.output, 32_768);
assert.deepEqual(bare.capabilities.input, ["text"]);
assert.deepEqual(bare.variants, []);
assert.equal(bare.compatibility, undefined);
assert.deepEqual(bare.cost, []);

const capped = toModel(providerID, { id: "x", context_window: 4_096 }, { output: 8_192 });
assert.equal(capped.limit.output, 4_096);

console.log("ok");
