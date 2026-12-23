import { z } from "zod";
import { mealSchema } from "./discovery";

// Private recommendation reasons carried in the top-level MCP tool result `_meta`
// for signed-in Genie dish searches only. Never part of the public tool contract,
// browser payloads, transcripts or model context: the Genie adapter validates these
// entries and renders allowlisted human-readable text for the owner.

export const reasonsKey = "twiggy.genie/reasons";

export const reasonSchema = z.discriminatedUnion("code", [
  z.strictObject({
    code: z.literal("affinity"),
    evidence: z.strictObject({ kind: z.enum(["base", "family", "cuisine"]), label: z.string().min(1).max(60) }),
  }),
  z.strictObject({ code: z.literal("meal"), evidence: z.strictObject({ meal: mealSchema }) }),
  z.strictObject({ code: z.enum(["spice", "rating", "speed", "affordability", "familiarity"]) }),
]);

export type Reason = z.output<typeof reasonSchema>;
