import { describe, expect, test } from "vitest";
import { getModel } from "../src/models.js";
import { streamSimpleOpenAIResponses } from "../src/providers/openai-responses.js";
import {
	parseResponsesUsage,
	processResponsesStream,
	serviceTierCostMultiplier,
} from "../src/providers/openai-responses-shared.js";
import { AssistantMessageEventStream } from "../src/utils/event-stream.js";
import type { AssistantMessage, Context, Model, ThinkingLevel } from "../src/types.js";

const context: Context = {
	systemPrompt: "You are concise.",
	messages: [{ role: "user", content: "Hello", timestamp: Date.now() }],
	tools: [],
};

async function capturePayload<TApi extends "openai-responses">(model: Model<TApi>, reasoning?: ThinkingLevel): Promise<any> {
	let payload: any;
	const stream = streamSimpleOpenAIResponses(model, context, {
		apiKey: "test-key",
		reasoning,
		cacheRetention: "none",
		onPayload: (nextPayload) => {
			payload = nextPayload;
			throw new Error("stop after payload capture");
		},
	});

	await stream.result();
	return payload;
}

describe("openai responses", () => {
	test("sends GPT-6.1 Sol with supported reasoning", async () => {
		const model = getModel("openai", "gpt-6.1-sol");
		for (const level of ["low", "medium", "high", "xhigh", "minimal"] as const) {
			const payload = await capturePayload(model, level);
			expect(payload.model).toBe("gpt-6.1-sol");
			expect(payload.reasoning.effort).toBe(level === "minimal" ? "low" : level);
		}
		expect((await capturePayload(model))?.reasoning).toBeUndefined();
	});

	test("sends GPT-6.1 Terra Fast as GPT-6.1 Terra on the priority tier", async () => {
		const fast = await capturePayload(getModel("openai", "gpt-6.1-terra-fast"), "medium");
		expect(fast.model).toBe("gpt-6.1-terra");
		expect(fast.service_tier).toBe("priority");
		expect(fast.reasoning.effort).toBe("medium");
		const standard = await capturePayload(getModel("openai", "gpt-6.1-terra"), "medium");
		expect(standard.model).toBe("gpt-6.1-terra");
		expect(standard.service_tier).toBeUndefined();
	});

	test("sends GPT-6.1 Sol Fast and Ultrafast as GPT-6.1 Sol on the priority and ultrafast tiers", async () => {
		for (const [id, tier] of [["gpt-6.1-sol-fast", "priority"], ["gpt-6.1-sol-ultrafast", "ultrafast"]] as const) {
			const payload = await capturePayload(getModel("openai", id), "medium");
			expect(payload.model).toBe("gpt-6.1-sol");
			expect(payload.service_tier).toBe(tier);
			expect(payload.reasoning.effort).toBe("medium");
		}
	});

	test("prices fast mode at 2x whether the response names it priority or fast, and ultrafast at 6x", () => {
		expect(serviceTierCostMultiplier("gpt-6.1-sol", "priority")).toBe(2);
		expect(serviceTierCostMultiplier("gpt-6.1-sol", "fast")).toBe(2);
		expect(serviceTierCostMultiplier("gpt-6.1-sol", "ultrafast")).toBe(6);
		expect(serviceTierCostMultiplier("gpt-6.1-sol", "default")).toBe(1);
	});

	test("replays reasoning across a switch between GPT-6.1 Sol and Sol Fast", async () => {
		const reasoning = { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "secret" };
		const history: Context = {
			...context,
			messages: [
				...context.messages,
				{
					role: "assistant",
					api: "openai-responses",
					provider: "openai",
					model: "gpt-6.1-sol",
					content: [
						{ type: "thinking", thinking: "", thinkingSignature: JSON.stringify(reasoning) },
						{ type: "text", text: "Hi." },
					],
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: "stop",
					timestamp: Date.now(),
				},
				{ role: "user", content: "Again", timestamp: Date.now() },
			],
		};
		for (const id of ["gpt-6.1-sol-fast", "gpt-6.1-sol-ultrafast"] as const) {
			let payload: any;
			await streamSimpleOpenAIResponses(getModel("openai", id), history, {
				apiKey: "test-key",
				cacheRetention: "none",
				onPayload: (nextPayload) => {
					payload = nextPayload;
					throw new Error("stop after payload capture");
				},
			}).result();
			expect(payload.input).toContainEqual(reasoning);
		}
	});

	test("usage goes by the base model when OpenAI runs a fast request on the default tier", async () => {
		const run = async (responseTier: string) => {
			const model = getModel("openai", "gpt-6.1-sol-ultrafast");
			const output = {
				role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [],
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop", timestamp: Date.now(),
			} as AssistantMessage;
			async function* events() {
				yield {
					type: "response.completed",
					response: {
						id: "resp_1", status: "completed", service_tier: responseTier,
						usage: { input_tokens: 1_000_000, output_tokens: 0, total_tokens: 1_000_000, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
					},
				} as any;
			}
			await processResponsesStream(events(), output, new AssistantMessageEventStream(), model, {
				serviceTier: "ultrafast" as any,
				applyServiceTierPricing: (usage, tier) => {
					const multiplier = serviceTierCostMultiplier(model.id, tier);
					usage.cost.input *= multiplier;
				},
			});
			return output;
		};
		const ultrafast = await run("ultrafast");
		expect(ultrafast.model).toBe("gpt-6.1-sol-ultrafast");
		expect(ultrafast.usage.cost.input).toBeCloseTo(12, 10);
		const downgraded = await run("default");
		expect(downgraded.model).toBe("gpt-6.1-sol");
		expect(downgraded.usage.cost.input).toBeCloseTo(2, 10);
	});

	test("a copied conversation goes by its original's cache identity", async () => {
		let payload: any;
		await streamSimpleOpenAIResponses(getModel("openai", "gpt-6.1-sol"), context, {
			apiKey: "test-key", sessionId: "copy", cacheKey: "original",
			onPayload: (nextPayload) => {
				payload = nextPayload;
				throw new Error("stop after payload capture");
			},
		}).result();
		expect(payload.prompt_cache_key).toBe("original");
	});

	test("separates GPT-5.6 cache reads and writes from uncached input", () => {
		const usage = parseResponsesUsage({
			input_tokens: 100,
			output_tokens: 20,
			total_tokens: 120,
			input_tokens_details: { cached_tokens: 30, cache_write_tokens: 10 },
		});

		expect(usage).toMatchObject({ input: 60, output: 20, cacheRead: 30, cacheWrite: 10, totalTokens: 120 });
	});

	test.each(["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"])("registers %s with explicit no-reasoning support", async (modelId) => {
		const model = getModel("openai", modelId) as Model<"openai-responses">;

		expect(model?.name).toContain("GPT-5.6");
		const payload = await capturePayload(model);
		expect(payload?.reasoning).toEqual({ effort: "none" });
	});

	test("sends explicit no-reasoning effort for GPT-5.5 instant", async () => {
		const model = getModel("openai", "gpt-5.5") as Model<"openai-responses">;

		const payload = await capturePayload(model);

		expect(payload?.reasoning).toEqual({ effort: "none" });
	});

	test("keeps GPT-5.4 instant behavior unchanged", async () => {
		const model = getModel("openai", "gpt-5.4") as Model<"openai-responses">;

		const payload = await capturePayload(model);

		expect(payload?.reasoning).toBeUndefined();
	});
});
