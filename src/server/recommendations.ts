// Recommendation feature switches and the server clock for meal context.
// ENABLE_MEMORY and ENABLE_TIME_HINTS are independent and off by default. With
// both off, signed-in Genie keeps the P07.5 ranking unless a meal is named.

const on = (value: string | undefined) => /^(?:1|true|on|yes)$/i.test(value?.trim() ?? "");

/** Test and local browser fixtures may pin the meal clock; never on Vercel or in production. */
function fixedClock(): Date | null {
  const allowed = process.env.VERCEL !== "1" && (process.env.NODE_ENV === "test"
    || (process.env.NODE_ENV === "development" && process.env.TWIGGY_E2E_FIXTURE === "1"));
  const raw = allowed ? process.env.TWIGGY_TEST_CLOCK : undefined;
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function recommendationSettings() {
  return {
    memory: on(process.env.ENABLE_MEMORY),
    time: on(process.env.ENABLE_TIME_HINTS),
    now: fixedClock() ?? new Date(),
  };
}

export type RecommendationSettings = ReturnType<typeof recommendationSettings>;
