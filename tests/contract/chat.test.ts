import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as chat } from "../../src/app/api/chat/route";
import { GET as conversation } from "../../src/app/api/conversations/[id]/route";
import { POST as createConversation } from "../../src/app/api/conversations/route";
import { POST as issueToken } from "../../src/app/api/eval/token/route";
import { GET as mcpGet, POST as mcpPost } from "../../src/app/mcp/route";
import { getDatabase } from "../../src/db/client";
import { testDatabaseUrl } from "../integration/database";
import { startContractServer } from "./http";

describe.skipIf(!testDatabaseUrl)("durable Genie discovery over HTTP", () => {
  let http: Awaited<ReturnType<typeof startContractServer>>;
  let mcpToolTraffic = 0;

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testDatabaseUrl!);
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("LLM_PROVIDER", "fixture");
    vi.stubEnv("LLM_MODEL", "fixture-discovery");
    vi.stubEnv("LLM_FALLBACK_PROVIDER", "");
    http = await startContractServer(async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/eval/token") return issueToken(request);
      if (path === "/api/conversations") return createConversation(request);
      if (path.startsWith("/api/conversations/")) {
        return conversation(request, { params: Promise.resolve({ id: path.split("/").at(-1)! }) });
      }
      if (path === "/api/chat") return chat(request);
      if (path === "/mcp") {
        if (request.method === "POST") {
          const packet = await request.clone().json() as { method?: string };
          if (packet.method === "tools/call") mcpToolTraffic++;
          return mcpPost(request);
        }
        return mcpGet(request);
      }
      return new Response(null, { status: 404 });
    });
    vi.stubEnv("APP_ORIGIN", http.origin);
    vi.stubEnv("BETTER_AUTH_URL", http.origin);
    vi.stubEnv("MCP_URL", `${http.origin}/mcp`);
  });

  afterAll(async () => {
    await http?.close();
    await getDatabase().$client.end();
    vi.unstubAllEnvs();
  });

  async function post(path: string, body: object, token?: string) {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(`${http.origin}${path}`, { method: "POST", body: JSON.stringify(body), headers });
  }

  async function owner() {
    const response = await post("/api/eval/token", { city: "Bengaluru", diet: "veg", allergens: ["peanuts"] });
    expect(response.status).toBe(200);
    return (await response.json() as { token: string }).token;
  }

  it("streams a real SDK tool call, persists the result, and replays the same request without another call", async () => {
    const token = await owner();
    const room = await post("/api/conversations", {}, token);
    expect(room.status).toBe(200);
    const { id, revision } = await room.json() as { id: string; revision: number };
    const body = {
      conversation_id: id, client_id: randomUUID(), revision,
      text: "Show vegetarian dosas in Bengaluru. Email tester@example.com",
    };

    const before = mcpToolTraffic;
    const response = await post("/api/chat", body, token);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const sse = await response.text();
    expect(sse).toContain("event: accepted");
    expect(sse).toContain('"name":"search_restaurants","phase":"start"');
    expect(sse).toContain('"name":"search_restaurants","phase":"end"');
    expect(sse).toContain("event: done");
    expect(sse).not.toContain(token);
    // Search, view_cart and, for a dish found at only a few restaurants, their matching menus. Never above the cap.
    const used = mcpToolTraffic - before;
    expect(used).toBeGreaterThanOrEqual(2);
    expect(used).toBeLessThanOrEqual(6);

    const details = await fetch(`${http.origin}/api/conversations/${id}`, { headers: { Authorization: `Bearer ${token}` } });
    const replay = await details.json() as { revision: number; turns: { user_text: string; status: string }[] };
    expect(replay.revision).toBe(1);
    expect(replay.turns).toHaveLength(1);
    expect(replay.turns[0].status).toBe("complete");
    expect(replay.turns[0].user_text).not.toContain("tester@example.com");

    const duplicate = await post("/api/chat", body, token);
    expect(await duplicate.text()).toContain("event: done");
    expect(mcpToolTraffic - before).toBe(used);
    expect((await post("/api/chat", { ...body, text: "A different request." }, token)).status).toBe(409);
    expect((await post("/api/chat", { ...body, client_id: randomUUID() }, token)).status).toBe(409);

    const foreign = await owner();
    expect((await post("/api/chat", body, foreign)).status).toBe(404);
    expect((await fetch(`${http.origin}/api/conversations/${id}`, { headers: { Authorization: `Bearer ${foreign}` } })).status).toBe(404);
  });

  it("recovers one read-only provider timeout with the configured fallback", async () => {
    vi.stubEnv("LLM_MODEL", "fixture-timeout");
    vi.stubEnv("LLM_FALLBACK_PROVIDER", "fixture");
    vi.stubEnv("LLM_FALLBACK_MODEL", "fixture-discovery");
    try {
      const token = await owner();
      const room = await post("/api/conversations", {}, token);
      const { id } = await room.json() as { id: string };
      const reply = await post("/api/chat", {
        conversation_id: id, client_id: randomUUID(), revision: 0, text: "Show dosa options",
      }, token);
      expect(await reply.text()).toContain("event: done");
      const response = await fetch(`${http.origin}/api/conversations/${id}`, { headers: { Authorization: `Bearer ${token}` } });
      const saved = await response.json();
      expect(saved.turns[0].status).toBe("complete");
      expect(saved.evidence.turn_usage.models.map((model: { model: string }) => model.model))
        .toEqual(["fixture-timeout", "fixture-discovery"]);
    } finally {
      vi.stubEnv("LLM_MODEL", "fixture-discovery");
      vi.stubEnv("LLM_FALLBACK_PROVIDER", "");
    }
  });
});
