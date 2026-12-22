import { z } from "zod";
import { decideReview } from "../../../../../commerce/checkout";
import { stageInput } from "../../../../../contracts/checkout";
import { getWebContext } from "../../../../../server/chat-context";
import { privateJson, problem, readJson } from "../../../../../server/http";
import { reviewProblem } from "../../../../../server/reviews";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const identity = await getWebContext(request, true);
    const id = z.uuid().safeParse((await params).id);
    if (!id.success) return problem(404, "NOT_FOUND", "That review is unavailable.");
    const input = stageInput.safeParse(await readJson(request));
    if (!input.success) return problem(400, "INVALID_INPUT", "Select the current approval stage.");
    const result = await decideReview(identity, id.data, input.data.stage);
    return privateJson({ stage_nonce: result.stage_nonce });
  } catch (error) {
    return reviewProblem(error);
  }
}
