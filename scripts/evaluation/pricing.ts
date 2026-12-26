// Published standard per-million-token rates used for the *equivalent* API cost estimate. The
// deployment uses free-tier keys; this is what the measured tokens would cost at list price.
export const pricing = {
  currency: "USD",
  retrieved: "2026-12-26",
  rates: {
    "google/gemini-3.5-flash-lite": { input: 0.30, output: 2.50, source: "https://ai.google.dev/gemini-api/docs/pricing (standard tier; output includes thinking tokens)" },
    "google/gemini-3.5-flash": { input: null, output: null, source: "not retrieved; unused unless reported in turn usage" },
    "groq/openai/gpt-oss-20b": { input: 0.17, output: 0.36, source: "https://console.groq.com/docs/model/openai/gpt-oss-20b (an older Groq listing shows 0.075/0.30)" },
    "groq/openai/gpt-oss-120b": { input: 0.33, output: 0.71, source: "https://console.groq.com/docs/model/openai/gpt-oss-120b (an older Groq listing shows 0.15/0.60)" },
  } as Record<string, { input: number | null; output: number | null; source: string }>,
};

/** Equivalent list-price cost, or null when a model has no recorded rate or tokens are missing. */
export function estimateCost(provider: string, model: string, input?: number, output?: number): number | null {
  if (provider === "fixture") return 0;
  const rate = pricing.rates[provider + "/" + model];
  if (!rate || rate.input === null || rate.output === null || input === undefined || output === undefined) return null;
  return (input * rate.input + output * rate.output) / 1_000_000;
}
