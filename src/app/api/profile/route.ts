import { profileInput } from "../../../contracts/identity";
import { getDatabase } from "../../../db/client";
import { readProfile, saveProfile } from "../../../db/repositories/profiles";
import { authOrigin, readBrowserPrincipal } from "../../../server/auth";
import { privateJson, problem, readJson } from "../../../server/http";

export const runtime = "nodejs";

const unauthorized = () => problem(401, "UNAUTHENTICATED", "Sign in to manage your profile.");
const unavailable = () => problem(503, "UNAVAILABLE", "The profile service is temporarily unavailable.");

export async function GET(request: Request): Promise<Response> {
  try {
    const principal = await readBrowserPrincipal(request.headers);
    if (!principal) return unauthorized();
    const profile = await readProfile(getDatabase(), principal);
    return privateJson(profile ?? { onboarding_required: true });
  } catch {
    return unavailable();
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    if (request.headers.get("origin") !== authOrigin()) {
      return problem(403, "ORIGIN_DENIED", "This request must come from Twiggy Genie.");
    }
    const principal = await readBrowserPrincipal(request.headers);
    if (!principal) return unauthorized();

    const parsed = profileInput.safeParse(await readJson(request));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue.path[0] === "allergens" && issue.path.length > 1) {
        return problem(400, "UNKNOWN_ALLERGEN", "Use supported allergen names.");
      }
      return problem(400, "INVALID_INPUT", issue.path[0] === "lat"
        ? "Enter a valid latitude and longitude pair."
        : "Check the required profile fields.");
    }

    const result = await saveProfile(getDatabase(), principal, parsed.data);
    switch (result.status) {
      case "saved": return privateJson(result.profile);
      case "unauthorized": return unauthorized();
      case "stale": return problem(409, "STALE_PROFILE", "Your profile changed. Reload it and try again.");
      case "outside_city": return problem(422, "INVALID_LOCATION", "Coordinates must be within 50 km of the selected city.");
      case "catalogue_unavailable": return unavailable();
    }
  } catch {
    return unavailable();
  }
}
