/**
 * Fast models are their base model on a faster service tier: the priority tier (OpenAI's "fast mode", 2x the standard
 * rates) or the ultrafast tier (6x). They get their own ids so a chat can pick one like any other model; requests name
 * the base model.
 */
const FAST_MODELS: Record<string, { baseId: string; serviceTier: "priority" | "ultrafast" }> = {
	"gpt-6.1-terra-fast": { baseId: "gpt-6.1-terra", serviceTier: "priority" },
	"gpt-6.1-sol-fast": { baseId: "gpt-6.1-sol", serviceTier: "priority" },
	"gpt-6.1-sol-ultrafast": { baseId: "gpt-6.1-sol", serviceTier: "ultrafast" },
};

/** The model id a request names: a fast model's base model, any other model's own id. */
export function responsesRequestModelId(modelId: string): string {
	return FAST_MODELS[modelId]?.baseId ?? modelId;
}

/** The service tier a fast model is requested on, undefined for any other model. */
export function fastModelServiceTier(modelId: string): "priority" | "ultrafast" | undefined {
	return FAST_MODELS[modelId]?.serviceTier;
}

/** Whether two model ids name the same model in requests, as a fast model and its base model do. */
export function sameRequestModel(a: string, b: string): boolean {
	return responsesRequestModelId(a) === responsesRequestModelId(b);
}
