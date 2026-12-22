import { z } from "zod";
import { chatProblem, getWebContext } from "../../../../server/chat-context";
import { privateJson, problem } from "../../../../server/http";
import { revokePersonalToken } from "../../../../server/personal-tokens";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const identity = await getWebContext(request, true);
    const id = z.uuid().safeParse((await params).id);
    if (!id.success) return problem(404, "NOT_FOUND", "That token is unavailable.");
    return privateJson(await revokePersonalToken(identity, id.data));
  } catch (error) {
    return chatProblem(error);
  }
}
