import { randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import { POST as chat } from "../../../src/app/api/chat/route";
import { POST as create } from "../../../src/app/api/conversations/route";
import { GET as detail } from "../../../src/app/api/conversations/[id]/route";
import { POST as token } from "../../../src/app/api/eval/token/route";
import { POST as mcp, GET as mcpGet } from "../../../src/app/mcp/route";
import { getDatabase } from "../../../src/db/client";
import type { ConversationDetail, ToolUsage } from "../../../src/contracts/chat";
import { openDiscoveryClient } from "../../../src/mcp/client";
import { startContractServer } from "../../contract/http";
import { testDatabaseUrl } from "../database";

export async function scenarioServer(beforeTool?: (name: string) => Promise<void>, loseReply?: (name: string) => boolean) {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl!);
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("LLM_PROVIDER", "fixture");
  vi.stubEnv("LLM_MODEL", "fixture-discovery");
  vi.stubEnv("LLM_FALLBACK_PROVIDER", "");
  const server = await startContractServer(async req => {
    const path = new URL(req.url).pathname;
    if (path === "/api/eval/token") return token(req);
    if (path === "/api/conversations") return create(req);
    if (path === "/api/chat") return chat(req);
    if (path.startsWith("/api/conversations/")) return detail(req, { params: Promise.resolve({ id: path.split("/").at(-1)! }) });
    if ((beforeTool || loseReply) && req.method === "POST") {
      const packet = await req.clone().json();
      if (packet.method === "tools/call") {
        await beforeTool?.(packet.params.name);
        const response = await mcp(req);
        if (loseReply?.(packet.params.name)) {
          await response.arrayBuffer();
          return new Response(null, { status: 503 });
        }
        return response;
      }
    }
    return req.method === "POST" ? mcp(req) : mcpGet(req);
  });
  vi.stubEnv("APP_ORIGIN", server.origin);
  vi.stubEnv("BETTER_AUTH_URL", server.origin);
  vi.stubEnv("MCP_URL", server.origin + "/mcp");
  async function post(path: string, data: object, bearer?: string) {
    return fetch(server.origin + path, { method: "POST", headers: { "Content-Type": "application/json",
      ...(bearer && { Authorization: "Bearer " + bearer }) }, body: JSON.stringify(data) });
  }
  return {
    origin: server.origin,
    close: async () => { await server.close(); await getDatabase().$client.end(); vi.unstubAllEnvs(); },
    post,
    async owner(city = "Bengaluru", diet = "veg", allergens: string[] = []) {
      const issued = await post("/api/eval/token", { city, diet, allergens });
      expect(issued.status).toBe(200);
      const bearer: string = (await issued.json()).token;
      const room = await post("/api/conversations", {}, bearer);
      const { id } = await room.json();
      const read = async () => (await (await fetch(server.origin + "/api/conversations/" + id,
        { headers: { Authorization: "Bearer " + bearer } })).json()) as ConversationDetail & {
          evidence: { tool_count: number; order_count: number; turn_usage: ToolUsage };
        };
      const send = async (text: string, extra: object = {}) => {
        const { revision } = await read();
        const stream = await post("/api/chat", { conversation_id: id, client_id: randomUUID(), revision, text, ...extra }, bearer);
        expect(await stream.text()).toContain("event: done");
        const saved = await read();
        return { ...saved, last: saved.turns.at(-1)! };
      };
      return { id, bearer, read, send, client: () => openDiscoveryClient(new URL("/mcp", server.origin), bearer) };
    },
  };
}
