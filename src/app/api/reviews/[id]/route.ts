import { z } from "zod";
import { readReview } from "../../../../commerce/checkout";
import { getWebContext } from "../../../../server/chat-context";
import { privateJson, problem } from "../../../../server/http";
import { reviewProblem } from "../../../../server/reviews";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const identity = await getWebContext(request);
    const id = z.uuid().safeParse((await params).id);
    if (!id.success) return problem(404, "NOT_FOUND", "That review is unavailable.");
    return privateJson(await readReview(identity, id.data));
  } catch (error) {
    return reviewProblem(error);
  }
}
