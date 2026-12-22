import { z } from "zod";
import { browserOrderAction as orderInput } from "../../../../../contracts/orders";
import { browserOrderAction } from "../../../../../server/browser-orders";
import { getWebContext } from "../../../../../server/chat-context";
import { privateJson, problem, readJson } from "../../../../../server/http";
import { reviewProblem } from "../../../../../server/reviews";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const identity = await getWebContext(request, true);
    const id = z.uuid().safeParse((await params).id);
    if (!id.success) return problem(404, "NOT_FOUND", "That order is unavailable.");
    const input = orderInput.safeParse(await readJson(request));
    if (!input.success) return problem(400, "INVALID_INPUT", "Select a valid order action.");
    return privateJson({ ok: true, data: await browserOrderAction(identity, id.data, input.data) });
  } catch (error) {
    return reviewProblem(error);
  }
}
