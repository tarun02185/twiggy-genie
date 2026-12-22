import { z } from "zod";
import { decideReview } from "../../../../../commerce/checkout";
import { decisionInput } from "../../../../../contracts/checkout";
import { getWebContext } from "../../../../../server/chat-context";
import { privateJson, problem, readJson } from "../../../../../server/http";
import { completeApprovedGenieReview, reviewProblem } from "../../../../../server/reviews";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const identity = await getWebContext(request, true);
    const id = z.uuid().safeParse((await params).id);
    if (!id.success) return problem(404, "NOT_FOUND", "That review is unavailable.");
    const input = decisionInput.safeParse(await readJson(request));
    if (!input.success) return problem(400, "INVALID_INPUT", "Select a valid review decision.");
    const { stage, stage_nonce, decision } = input.data;
    const result = await decideReview(identity, id.data, stage, { nonce: stage_nonce, value: decision });
    const stageResult = { status: result.status, approved: result.approved, required: result.required };
    if (result.source === "genie" && result.status === "open" && result.approved === result.required) {
      return privateJson({ ...stageResult, ...await completeApprovedGenieReview(identity, id.data) });
    }
    return privateJson(stageResult);
  } catch (error) {
    return reviewProblem(error);
  }
}
