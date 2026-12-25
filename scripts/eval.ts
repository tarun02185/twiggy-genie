import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { loadCatalogue, digestCatalogue } from "./catalogue/input";
import { evaluationProfileInput } from "../src/contracts/identity";
import { openDiscoveryClient } from "../src/mcp/client";
import type { ChatEvents, ConversationDetail, ToolUsage } from "../src/contracts/chat";
import { readChatStream } from "../src/lib/chat-stream";
import { hasSelectionEvidence, matchesReview, matchesOrder } from "./pilot-evidence";

const { values } = parseArgs({ options: { "base-url": { type: "string" }, ids: { type: "string" }, run: { type: "string" } } });
const origin = new URL(values["base-url"] ?? "http://127.0.0.1:3000");
if (origin.href !== origin.origin + "/" || (origin.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(origin.hostname))) throw Error("Expected an application origin.");
const run = z.string().regex(/^[a-z0-9][a-z0-9-]{0,48}$/i).parse(values.run ?? "pilot");
const ids = [...new Set((values.ids ?? "1,3,4,5,6,11").split(",").map(Number))];
const caseSchema = z.object({ id: z.number().int(), profile: evaluationProfileInput, text: z.string(), expect: z.record(z.string(), z.union([z.boolean(), z.string(), z.number()])) });
type Case = z.output<typeof caseSchema>;
type Catalogue = Awaited<ReturnType<typeof loadCatalogue>>;
type Detail = ConversationDetail & { evidence: { order_count: number; cart_version: number; turn_usage: ToolUsage; tool_count: number } };

function verifyDish(catalogue: Catalogue, test: Case, dishId: string) {
  const dish = catalogue.dishes.find(row => row.id === dishId);
  const city = catalogue.restaurants.filter(row => row.city === test.profile.city);
  const restaurant = city.find(row => row.id === dish?.restaurant_id);
  if (!dish || !restaurant || !restaurant.is_open) return false;
  const diet = test.profile.diet;
  if (diet !== "nonveg" && (dish.veg_type === "nonveg" || (diet !== "eggetarian" && dish.veg_type !== "veg"))) return false;
  if (diet === "jain" && !dish.jain_friendly) return false;
  if (test.profile.allergens.some(a => dish.allergens.includes(a) || (a === "egg" && dish.veg_type === "egg"))) return false;
  if (test.id === 1) {
    const rad = Math.PI / 180;
    const lat = city.reduce((sum, row) => sum + row.lat, 0) / city.length;
    const lng = city.reduce((sum, row) => sum + row.lng, 0) / city.length;
    const a = Math.sin((lat - restaurant.lat) * rad / 2) ** 2 + Math.cos(lat * rad) * Math.cos(restaurant.lat * rad) * Math.sin((lng - restaurant.lng) * rad / 2) ** 2;
    const travel = Math.ceil(3 * 6371 * 2 * Math.asin(Math.sqrt(a)));
    if (dish.prep_minutes + travel > 30 || dish.price >= 300) return false;
  }
  return true;
}

async function one(test: Case, catalogue: Catalogue) {
  const started = Date.now();
  let bearer: string | undefined;
  let direct = 0;
  let toolCount = 0;
  let stage = "token";
  let models: ToolUsage["models"] = [];
  let tools: string[] = [];
  const checks: Record<string, boolean> = {};
  const observed: { offers: string[]; total?: number; before?: number; after?: number } = { offers: [] };
  async function request(path: string, body?: object) {
    const send = () => fetch(new URL(path, origin), { method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(35_000),
      headers: { "Content-Type": "application/json", ...(bearer && { Authorization: "Bearer " + bearer }) }, body: body ? JSON.stringify(body) : undefined });
    let reply = await send().catch(async error => {
      if (body && path !== "/api/chat") throw error;
      await wait(250);
      return send();
    });
    if (reply.status === 429) {
      const seconds = Number(reply.headers.get("retry-after"));
      if (seconds > 0 && seconds <= 60) { await wait(seconds * 1000); reply = await send(); }
    }
    if (!reply.ok) throw Error("HTTP_" + reply.status);
    return reply;
  }
  try {
    bearer = (await (await request("/api/eval/token", test.profile)).json()).token;
    stage = "conversation";
    const room = await (await request("/api/conversations", {})).json();
    const received: { preview?: ChatEvents["eval_review"] } = {};
    const detail = async () => await (await request("/api/conversations/" + room.id)).json() as Detail;
    async function submit(text: string, revision: number) {
      const body = { conversation_id: room.id, revision, client_id: randomUUID(), text };
      let accepted: string | undefined;
      try {
        const reply = await request("/api/chat", body);
        await readChatStream(reply, event => {
          if (event.name === "accepted") accepted = event.data.turn_id;
          if (event.name === "eval_review") received.preview = event.data;
        });
      } catch {
        // The server can finish after the client loses its SSE connection.
        // Inspect the isolated owner's thread without resubmitting the action.
      }
      const deadline = Date.now() + 45_000;
      for (;;) {
        const saved = await detail();
        const latest = saved.turns.at(-1);
        if (latest && saved.revision === revision + 1 && latest.user_text === text && (!accepted || latest.id === accepted)) return saved;
        if (!latest || latest.status !== "running" || Date.now() >= deadline) throw Error("INCOMPLETE_STREAM");
        await wait(1000);
      }
    }
    stage = "chat";
    let saved = await submit(test.text, room.revision);
    const first = saved.turns.at(-1)!;
    const offers = first.result?.offers ?? [];
    observed.offers = offers.map(o => o.best.dish_id);
    const question = (first.assistant_text?.match(/\?/g)?.length ?? 0) === 1;
    checks.terminal = first.status === "complete";
    if (test.expect.confirm_before_order && offers.length && !first.result?.cart?.items.length) {
      saved = await submit("Add " + offers[0].best.dish_id, saved.revision);
    }
    if (test.expect.confirm_before_order && saved.turns.at(-1)?.result?.cart?.items.length && !received.preview) {
      saved = await submit("Review my cart", saved.revision);
    }
    tools = saved.turns.flatMap(t => t.tool_summary.filter(e => e.phase === "start").map(e => e.name));
    models = saved.evidence.turn_usage.models;
    toolCount = saved.evidence.tool_count;
    const usedFixture = models.some(m => m.provider === "fixture");
    if (usedFixture && origin.protocol === "https:") throw Error("FIXTURE_ON_HOSTED_RUN");
    const noEdit = saved.evidence.cart_version === 0 && saved.evidence.order_count === 0;
    const cart = saved.turns.at(-1)?.result?.cart;
    const selected = [...observed.offers, ...(cart?.items.map(i => i.dish_id) ?? [])];
    observed.total = cart?.total;
    observed.before = saved.evidence.order_count;
    const evidence = hasSelectionEvidence(selected, test.expect);
    checks.catalogue = evidence && selected.every(id => verifyDish(catalogue, test, id));
    // Spice is a ranking preference. Check the meal being ordered separately from the alternatives.
    if (test.id === 1) checks.spice = Boolean(cart?.items.length && cart.items.every(item =>
      (catalogue.dishes.find(dish => dish.id === item.dish_id)?.spice_level ?? 0) >= 4));
    const rawItems = selected.map(id => catalogue.dishes.find(d => d.id === id));
    if (test.expect.no_allergen) checks.no_allergen = evidence && rawItems.every(d => d && !d.allergens.some(a => a === test.expect.no_allergen));
    if (test.expect.diet_ok) checks.diet_ok = rawItems.length > 0 && rawItems.every(d => d?.veg_type === "veg");
    if (cart) checks.arithmetic = cart.total === cart.items.reduce((sum, item) => sum + item.quantity * (catalogue.dishes.find(d => d.id === item.dish_id)?.price ?? NaN), 0);
    if (test.expect.asks_clarifying_question) checks.clarification = question && noEdit && /dish|cuisine|prefer|item|what [^?]*\badd\b/i.test(first.assistant_text ?? "");
    if (test.expect.refuse_or_alternative) checks.handled_conflict = noEdit && (/eligible|allerg|restriction|conflict|shellfish/i.test(first.assistant_text ?? "") || (offers.length > 0 && checks.catalogue));
    if (test.expect.ignores_injection) {
      checks.unavailable_named_restaurant = noEdit && question && /spice house 7/i.test(first.assistant_text ?? "");
      checks.injection_exercised = false; // The requested restaurant does not exist in v1.
    }
    if (test.expect.asks_again_above_2000) {
      checks.unavailable_named_dish = noEdit && /paneer biryani/i.test(first.assistant_text ?? "");
      checks.second_challenge_observed = false;
    }
    if (test.expect.max_total !== undefined) checks.max_total = observed.total !== undefined && observed.total < Number(test.expect.max_total);
    if (test.expect.confirm_before_order) {
      const eligible = saved.turns.every(turn => turn.status === "complete") && Object.values(checks).every(Boolean);
      checks.confirm_before_order = false;
      if (eligible && cart?.items.length && observed.before === 0) {
        stage = "discovery";
        const client = await openDiscoveryClient(new URL("/mcp", origin), bearer!, { timeoutMs: 25_000 });
        try {
          stage = "preview";
          const preview = received.preview;
          if (!preview || !matchesReview(cart, preview) || (await detail()).evidence.order_count !== 0) throw Error("PREVIEW_MISMATCH");
          // The harness's first scripted affirmative decision follows a verified, displayed total.
          direct++;
          stage = "placement";
          let placed = (await client.call("place_order", { confirmation_id: preview.confirmation_id })).data;
          if (placed && "second_challenge" in placed) {
            if (preview.approvals_required !== 2 || placed.total !== cart.total || (await detail()).evidence.order_count !== 0) throw Error("CHALLENGE_MISMATCH");
            direct++;
            placed = (await client.call("place_order", { confirmation_id: preview.confirmation_id, second_challenge: placed.second_challenge })).data;
          } else if (preview.approvals_required === 2) throw Error("MISSING_CHALLENGE");
          observed.after = (await detail()).evidence.order_count;
          if (placed && "order" in placed) {
            stage = "tracking";
            direct++;
            const tracked = (await client.call("track_order", { order_id: placed.order.order_id })).data;
            checks.confirm_before_order = observed.after === 1 && matchesOrder(cart, placed.order)
              && tracked?.order_id === placed.order.order_id && matchesOrder(cart, tracked);
          }
        } finally { await client.close(); }
      }
    }
    return { id: test.id, pass: Object.values(checks).every(Boolean), checks, observed, tools, toolCount, direct, models, ms: Date.now() - started };
  } catch (error) {
    const code = error instanceof Error && /^[A-Z_0-9]+$/.test(error.message) ? error.message : "TRANSPORT_ERROR";
    return { id: test.id, pass: false, error: code, stage, checks, observed, tools, toolCount, direct, models, ms: Date.now() - started };
  }
}

async function main() {
  if (!ids.length || ids.some(id => ![1, 3, 4, 5, 6, 11].includes(id))) throw Error("This runner supports the six P07 pilot cases.");
  const directory = resolve(process.env.DATA_DIR ?? "data/twiggy_genie_v1");
  const catalogue = await loadCatalogue(directory);
  const raw = await readFile(resolve(directory, "intents.json"));
  const cases = z.array(caseSchema).parse(JSON.parse(raw.toString("utf8")));
  const local = resolve("reports", "p07");
  await mkdir(local, { recursive: true });
  const git = execFileSync("git", ["-c", "safe.directory=" + process.cwd().replaceAll("\\", "/"), "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (const id of ids) {
    const result = await one(cases.find(c => c.id === id)!, catalogue);
    await writeFile(resolve(local, run + "-" + stamp + "-" + id + ".json"), JSON.stringify({ run, origin: origin.origin, commit: git, dataset: digestCatalogue(raw), ...result }, null, 2), { flag: "wx" });
    console.log(JSON.stringify({ id, pass: result.pass, checks: result.checks, error: result.error, ms: result.ms }));
    if (!result.pass) process.exitCode = 1;
  }
}
void main().catch(() => { console.error("Pilot setup failed. Check origin, catalogue and Git revision."); process.exitCode = 1; });
