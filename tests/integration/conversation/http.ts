import { randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { POST as chat } from "../../../src/app/api/chat/route";
import { GET as authGet, POST as authPost } from "../../../src/app/api/auth/[...all]/route";
import { PUT as putProfile } from "../../../src/app/api/profile/route";
import { POST as cartAction } from "../../../src/app/api/cart/action/route";
import { POST as orderAction } from "../../../src/app/api/orders/[id]/action/route";
import { GET as orderEvents } from "../../../src/app/api/orders/[id]/events/route";
import { POST as voiceSpeak } from "../../../src/app/api/voice/speak/route";
import { POST as voiceTranscribe } from "../../../src/app/api/voice/transcribe/route";
import { POST as create } from "../../../src/app/api/conversations/route";
import { GET as detail } from "../../../src/app/api/conversations/[id]/route";
import { POST as token } from "../../../src/app/api/eval/token/route";
import { POST as mcp, GET as mcpGet } from "../../../src/app/mcp/route";
import { getDatabase } from "../../../src/db/client";
import type { ConversationDetail, ToolUsage } from "../../../src/contracts/chat";
import { openDiscoveryClient } from "../../../src/mcp/client";
import { startContractServer } from "../../contract/http";
import { testDatabaseUrl } from "../database";

type JsonRpc = { result?: Record<string, unknown> } & Record<string, unknown>;
/** Observe MCP tools/call requests and optionally rewrite JSON-RPC replies (both JSON and SSE framing). */
export type Intercept = { request?: (packet: { params: { name: string; arguments?: Record<string, unknown> } }) => void;
  reply?: (name: string, message: JsonRpc) => void; raw?: (name: string, body: string) => void };

async function rewriteReply(response: Response, name: string, intercept: Intercept) {
  const body = await response.text();
  if (!intercept.reply) {
    intercept.raw?.(name, body);
    return new Response(body, { status: response.status, headers: response.headers });
  }
  const edit = (text: string) => { const message = JSON.parse(text) as JsonRpc; intercept.reply!(name, message); return JSON.stringify(message); };
  const stream = (response.headers.get("content-type") ?? "").includes("event-stream");
  const rewritten = stream
    ? body.split("\n").map((line) => line.startsWith("data: ") && line.length > 6 ? "data: " + edit(line.slice(6)) : line).join("\n")
    : edit(body);
  // Record what the Genie client actually receives.
  intercept.raw?.(name, rewritten);
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(rewritten, { status: response.status, headers });
}

export async function scenarioServer(beforeTool?: (name: string) => Promise<void>, loseReply?: (name: string) => boolean, intercept?: Intercept) {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl!);
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("LLM_PROVIDER", "fixture");
  vi.stubEnv("LLM_MODEL", "fixture-discovery");
  vi.stubEnv("LLM_FALLBACK_PROVIDER", "");
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("PREVIEW_KEY", randomBytes(32).toString("base64"));
  const server = await startContractServer(async req => {
    const path = new URL(req.url).pathname;
    if (path === "/api/eval/token") return token(req);
    if (path === "/api/conversations") return create(req);
    if (path === "/api/chat") return chat(req);
    if (path.startsWith("/api/auth/")) return req.method === "POST" ? authPost(req) : authGet(req);
    if (path === "/api/profile") return putProfile(req);
    if (path === "/api/cart/action") return cartAction(req);
    if (path === "/api/voice/transcribe") return voiceTranscribe(req);
    if (path === "/api/voice/speak") return voiceSpeak(req);
    const order = /^\/api\/orders\/([^/]+)\/(events|action)$/.exec(path);
    if (order) return (order[2] === "events" ? orderEvents : orderAction)(req, { params: Promise.resolve({ id: order[1] }) });
    if (path.startsWith("/api/conversations/")) return detail(req, { params: Promise.resolve({ id: path.split("/").at(-1)! }) });
    if ((beforeTool || loseReply || intercept) && req.method === "POST") {
      const packet = await req.clone().json();
      if (packet.method === "tools/call") {
        await beforeTool?.(packet.params.name);
        intercept?.request?.(packet);
        const response = intercept ? await rewriteReply(await mcp(req), packet.params.name, intercept) : await mcp(req);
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
    /** A signed-in browser customer: real signup, profile and session cookie, so web-only flows apply. */
    async web(profile: { city: string; diet: string; allergens: string[]; budget?: number | null }) {
      const headers = (cookie?: string) => ({ "Content-Type": "application/json", Origin: server.origin, ...(cookie && { Cookie: cookie }) });
      const email = `journey-${randomUUID()}@example.com`;
      const signup = await fetch(server.origin + "/api/auth/sign-up/email", { method: "POST", headers: headers(),
        body: JSON.stringify({ email, password: randomUUID(), name: "Journey Test" }) });
      expect(signup.status).toBe(200);
      const cookie = signup.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
      const saved = await fetch(server.origin + "/api/profile", { method: "PUT", headers: headers(cookie),
        body: JSON.stringify({ address: "Journey Test Road", budget: null, ...profile }) });
      expect(saved.status).toBe(200);
      const room = await fetch(server.origin + "/api/conversations", { method: "POST", headers: headers(cookie), body: "{}" });
      const { id } = await room.json() as { id: string };
      const read = async () => (await (await fetch(server.origin + "/api/conversations/" + id, { headers: headers(cookie) })).json()) as ConversationDetail;
      const send = async (text: string, extra: object = {}) => {
        const { revision } = await read();
        const stream = await fetch(server.origin + "/api/chat", { method: "POST", headers: headers(cookie),
          body: JSON.stringify({ conversation_id: id, client_id: randomUUID(), revision, text, ...extra }) });
        const body = await stream.text();
        expect(body).toContain("event: done");
        const detail = await read();
        return { ...detail, last: detail.turns.at(-1)!, stream: body };
      };
      const cart = async (action: string, args: object = {}) => (await (await fetch(server.origin + "/api/cart/action", {
        method: "POST", headers: headers(cookie), body: JSON.stringify({ conversation_id: id, client_id: randomUUID(), action, args }),
      })).json()) as { ok: boolean; data?: { version: number; items: { dish_id: string; quantity: number }[]; total: number; limit_inr: number | null }; error?: { code: string } };
      return { id, cookie, email, read, send, cart };
    },
  };
}
