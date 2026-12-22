import { z } from "zod";
import { listConversations, newConversation } from "../../../db/repositories/conversations";
import { ChatError, chatProblem, getChatContext } from "../../../server/chat-context";
import { privateJson, readJson } from "../../../server/http";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  try {
    const cursor = z.uuid().nullable().safeParse(new URL(request.url).searchParams.get("cursor"));
    if (!cursor.success) throw new ChatError(400, "INVALID_INPUT", "The conversation cursor is invalid.");
    return privateJson(await listConversations(await getChatContext(request), cursor.data ?? undefined));
  } catch (error) {
    return chatProblem(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const context = await getChatContext(request, true);
    if (!z.strictObject({}).safeParse(await readJson(request)).success) {
      throw new ChatError(400, "INVALID_INPUT", "Send an empty JSON object to start a conversation.");
    }
    return privateJson(await newConversation(context));
  } catch (error) {
    return chatProblem(error);
  }
}
