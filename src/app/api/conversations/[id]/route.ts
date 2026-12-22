import { z } from "zod";
import { getConversation } from "../../../../db/repositories/conversations";
import { ChatError, chatProblem, getChatContext } from "../../../../server/chat-context";
import { privateJson } from "../../../../server/http";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const id = z.uuid().safeParse((await params).id);
    if (!id.success) throw new ChatError(404, "NOT_FOUND", "That conversation is unavailable.");
    const cursor = z.uuid().nullable().safeParse(new URL(request.url).searchParams.get("cursor"));
    if (!cursor.success) throw new ChatError(400, "INVALID_INPUT", "The turn cursor is invalid.");
    return privateJson(await getConversation(await getChatContext(request), id.data, cursor.data ?? undefined));
  } catch (error) {
    return chatProblem(error);
  }
}
