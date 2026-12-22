import { z } from "zod";
import { listOrders } from "../../../commerce/orders";
import { getWebContext } from "../../../server/chat-context";
import { privateJson, problem } from "../../../server/http";
import { reviewProblem } from "../../../server/reviews";

export async function GET(request: Request) {
  try {
    const identity = await getWebContext(request);
    const cursor = new URL(request.url).searchParams.get("cursor");
    if (cursor !== null && !z.uuid().safeParse(cursor).success) return problem(404, "NOT_FOUND", "That order is unavailable.");
    return privateJson(await listOrders(identity.db, identity.ownerId, cursor ?? undefined));
  } catch (error) {
    return reviewProblem(error);
  }
}
