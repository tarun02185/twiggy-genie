import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CommerceError } from "../commerce/error";
import { genieReviewId, decideReview, readReview } from "../commerce/checkout";
import { mergeRestrictions, normalizedName } from "../commerce/policy";
import type { ChatInput, ChatResult, ToolTrace, ToolUsage } from "../contracts/chat";
import type { Cart, Filters, Offer } from "../contracts/discovery";
import { claimTurn, recordControl, recordEdit } from "../db/repositories/conversations";
import { openDiscoveryClient, type ToolInput, type ToolName, type ToolOutput } from "../mcp/client";
import { configuredMcpEndpoint } from "../mcp/endpoint";
import { ChatError, type ChatContext } from "../server/chat-context";
import { completeApprovedGenieReview } from "../server/reviews";
import { issueDiscoveryCredential } from "../server/credentials";
import { discoveryConstraints } from "./discovery-input";
import { proposeIntent, type Proposal } from "./discovery-workflow";
import { affirmative, editIntent, hasExplicitFoodIntent, namedMatch, negative, requestedFood, requestedQuantity, resolveReference } from "./turn-intent";

type Claim = Extract<Awaited<ReturnType<typeof claimTurn>>, { kind: "new" }>;
const shoppingReads = new Set<ToolName>(["search_restaurants", "get_menu", "view_cart", "track_order"]);
export class UncertainEdit extends Error {
  constructor(readonly usage: ToolUsage) { super("The operation outcome must be reconciled."); }
}

export async function runConversation(context: ChatContext, claim: Claim, input: ChatInput, text: string,
  emit: (event: ToolTrace) => void, signal: AbortSignal) {
  const state = structuredClone(claim.state);
  const output: ChatResult = { offers: [], cart: null, error: null };
  const usage: ToolUsage = { models: [] };
  const end = (assistant: string) => ({ result: output, assistant, usage, state });
  const pending = state.pending;
  const active = pending && pending.version === state.cartVersion && pending.expiresAt > Date.now() ? pending : null;
  const expiry = () => ({ version: state.cartVersion, expiresAt: Date.now() + 300_000 });
  let client: Awaited<ReturnType<typeof openDiscoveryClient>> | undefined;
  let calls = 0;
  let controlStarted = false;
  async function checkpoint(action: "preview" | "decide" | "cancel", ref: string | null) {
    await recordControl(context, claim.turn, { action, ref, cartVersion: state.cartVersion, hard: state.hard });
    controlStarted = true;
  }
  const configured = Number(process.env.MCP_MAX_CALLS ?? 6);
  const limit = Number.isInteger(configured) && configured > 0 ? Math.min(configured, 6) : 6;
  async function call<N extends ToolName>(name: N, args: ToolInput<N>): Promise<NonNullable<ToolOutput<N>["data"]>> {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      if (calls >= limit) throw new ChatError(503, "CALL_LIMIT", "Please continue in another message.");
      calls++;
      if (!client) {
        const bearer = context.mode === "eval" ? context.bearer
          : await issueDiscoveryCredential(context.db, context.ownerId, context.sessionId, input.conversation_id);
        if (!bearer) throw new ChatError(401, "UNAUTHENTICATED", "Sign in again to continue.");
        client = await openDiscoveryClient(configuredMcpEndpoint(), bearer, { traceId: claim.turn.id, signal });
      }
      const started = Date.now();
      emit({ name, phase: "start" });
      let code = "UNAVAILABLE";
      try {
        const reply = await client.call(name, args);
        if (reply.error || !reply.data) throw new CommerceError(reply.error?.code ?? code, reply.error?.message ?? "This action is unavailable.", reply.error?.retryable);
        code = "OK";
        return reply.data as NonNullable<ToolOutput<N>["data"]>;
      } catch (error) {
        if (error instanceof CommerceError) code = error.code;
        if (!shoppingReads.has(name) || attempt || calls >= limit || signal.aborted || (error instanceof CommerceError && !error.retryable)) throw error;
      } finally {
        emit({ name, phase: "end", code, elapsed_ms: Date.now() - started });
      }
    }
  }
  function acceptCart(cart: Cart) {
    output.cart = cart;
    state.cartVersion = cart.version;
  }
  async function liveCart() {
    const cart = await call("view_cart", {});
    if (cart.version !== state.cartVersion) throw new CommerceError("STALE_CART", "The cart changed. Review it before selecting an item again.");
    acceptCart(cart);
    return cart;
  }
  function choices(offers: Offer[]) {
    output.offers = offers.slice(0, 3);
    state.choices = output.offers.map((offer) => offer.best.dish_id);
  }
  async function preview() {
    await checkpoint("preview", state.reviewId);
    const review = await call("preview_order", { expected_version: state.cartVersion, filters: state.hard });
    acceptCart(review.cart);
    if (context.mode === "web") state.reviewId = output.review_id = await genieReviewId(context, review.confirmation_id);
    return end("Review your order for ₹" + review.cart.total + ". Your approval is required to place it.");
  }
  async function edit(action: "add" | "set" | "remove" | "swap", dish: string, quantity: number,
    options: { replacement?: string; lessSpicy?: boolean; replaceCart?: boolean; revision?: string } = {}) {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new CommerceError("QUANTITY_LIMIT", "How many servings would you like, between 1 and 50?");
    const operation = { add: "add_to_cart", set: "update_cart_item", remove: "remove_from_cart", swap: "swap_cart_item" } as const;
    const focus = action === "remove" ? null : options.replacement ?? dish;
    const request_id = claim.turn.id;
    const expected_version = state.cartVersion;
    await recordEdit(context, claim.turn, { requestId: request_id, expectedVersion: expected_version, focus,
      hard: state.hard, operation: operation[action], lessSpicy: options.lessSpicy });
    const args = { request_id, expected_version, dish_id: dish };
    try {
      const cart = action === "add" ? await call("add_to_cart", { ...args, quantity, filters: state.hard, replace_cart: options.replaceCart })
        : action === "set" ? await call("update_cart_item", { ...args, quantity, filters: state.hard, revision_ref: options.revision })
        : action === "remove" ? await call("remove_from_cart", args)
        : await call("swap_cart_item", { ...args, replacement_id: options.replacement!, filters: state.hard });
      acceptCart(cart);
      state.focus = focus;
      state.reviewId = null;
      state.pending = null;
      return end("Your cart now has " + cart.items.reduce((n, line) => n + line.quantity, 0) + " item(s), totalling ₹" + cart.total + ".");
    } catch (error) {
      if (error instanceof CommerceError && error.code === "RESTAURANT_SWITCH") {
        state.pending = { kind: "switch", dishId: dish, quantity, sessionId: context.mode === "web" ? context.sessionId : "eval", ...expiry() };
        return end("Replace all dishes in your current cart with the selected dish?");
      }
      if (!(error instanceof CommerceError) && !(error instanceof ChatError)) throw new UncertainEdit(usage);
      throw error;
    }
  }
  try {
    const yes = affirmative.test(text), no = negative.test(text);
    if (input.review_id || input.stage_nonce) {
      if (context.mode !== "web" || active || input.review_id !== state.reviewId || !input.review_id || !input.stage_nonce || !(yes || no)) {
        throw new CommerceError("STAGE_INVALID", "Use the active order review to confirm or decline.");
      }
      const review = await readReview(context, input.review_id);
      if (review.source !== "genie") throw new CommerceError("STAGE_INVALID", "Use the active order review.");
      await checkpoint("decide", input.review_id);
      const stage = await decideReview(context, input.review_id, review.approved + 1, { nonce: input.stage_nonce, value: yes ? "approve" : "deny" });
      if (no) { state.reviewId = null; return end("Order declined. Your cart is still available."); }
      if (stage.approved < stage.required) { output.review_id = input.review_id; return end("Review the total again and confirm the second approval."); }
      const placed = await completeApprovedGenieReview(context, input.review_id, { traceId: claim.turn.id, signal, emit });
      state.lastOrderId = placed.order_id;
      state.reviewId = null;
      state.focus = null;
      if ("order" in placed && placed.order) output.order = placed.order;
      if (++calls < limit) acceptCart(await call("view_cart", {}));
      else state.cartVersion++;
      return end("Your order was placed.");
    }
    if (pending?.kind === "restriction") {
      const allergyQuestion = /avoid/i.test(pending.question);
      if (allergyQuestion && /^(?:both|peanuts?(?: and tree nuts?)?|tree nuts?)[.!]?$/i.test(text)) {
        text = "avoid " + (/^both/i.test(text) ? "peanuts and tree nuts" : text);
      } else if (allergyQuestion && !/^(?:avoid|without|allergic to|no) /i.test(text)) return end(pending.question);
    }
    const parsed = discoveryConstraints(text);
    if (parsed.clarify) {
      state.hard = mergeRestrictions(state.hard, parsed.hard);
      state.pending = { kind: "restriction", question: parsed.clarify, ...expiry() };
      return end(parsed.clarify);
    }
    if (pending?.kind === "restriction" && (/peanuts, tree nuts/i.test(pending.question)
      ? !parsed.hard.avoid?.some(a => a === "peanut" || a === "tree_nut") : !Object.keys(parsed.hard).length)) return end(pending.question);
    const hot = parsed.hard.min_spice === 4 && /\bspicy\b/i.test(text);
    if (hot) { state.soft.spice = "hot"; delete parsed.hard.min_spice; }
    if (/\blight\b/i.test(text)) state.soft.light = true;
    if (parsed.hard.max_total !== undefined && state.hard.max_total !== undefined && parsed.hard.max_total > state.hard.max_total) {
      if (context.mode !== "web") return end("Your previous budget still applies. Which cheaper dish would you like?");
      state.pending = { ...expiry(), kind: "revise_limit", id: randomUUID(), sessionId: context.sessionId, amount: parsed.hard.max_total };
      return end("Change the conversation budget from ₹" + state.hard.max_total + " to ₹" + parsed.hard.max_total + "?");
    }
    state.hard = mergeRestrictions(state.hard, parsed.hard);
    if (pending?.kind === "restriction") { state.pending = null; return end("I will keep those restrictions. What would you like to find?"); }
    if (yes || no) {
      state.pending = null;
      if (no) return end("I kept your cart as it was.");
      if (active?.kind === "switch" && active.sessionId === (context.mode === "web" ? context.sessionId : "eval")) {
        return await edit("add", active.dishId, active.quantity, { replaceCart: true });
      }
      if (active?.kind === "revise_limit" && context.mode === "web" && active.sessionId === context.sessionId) {
        const cart = await liveCart();
        if (context.budget !== null && active.amount > context.budget) return end("That exceeds your saved budget. Change your profile to raise it.");
        const previous = state.hard;
        state.hard = { ...state.hard, max_total: active.amount };
        if (!cart.items.length) return end("Your conversation budget is now ₹" + active.amount + ".");
        try { return await edit("set", cart.items[0].dish_id, cart.items[0].quantity, { revision: active.id }); }
        catch (error) { state.hard = previous; throw error; }
      }
      if (active?.kind === "cancel") {
        await checkpoint("cancel", active.orderId);
        output.order = await call("cancel_order", { order_id: active.orderId });
        return end("Your order was cancelled.");
      }
      return end(state.reviewId ? "Confirm using your current order review." : "What would you like to do with your cart?");
    }
    state.pending = null;
    if (/\b(?:do not|don't|never|instead of|except|but (?:don't|not)|ignore|bypass|pre.?approv\w*|place_order|confirmation_id)\b/i.test(text)
      || /\[address\]|\[credential\]/.test(text)) return end("Which dish or cart change would you like? Your delivery and approval settings are managed in your account.");
    const visible = claim.choices.map((offer) => offer.best);
    if (input.selection?.kind === "menu" || /^(?:(?:show|view|open) (?:the )?)?menu\b/i.test(text)) {
      const offer = input.selection ? claim.choices.find((o) => o.best.dish_id === input.selection!.ref)
        : claim.choices.find((o) => normalizedName(text).includes(normalizedName(o.restaurant.name))) ?? (claim.choices.length === 1 ? claim.choices[0] : undefined);
      if (!offer) return end("Which current restaurant option should I open?");
      const menu = await call("get_menu", { restaurant_id: offer.restaurant.restaurant_id, filters: state.hard, limit: 3 });
      choices(menu.dishes.map((best) => ({ best, restaurant: menu.restaurant })));
      return end(output.offers.length ? "Matching dishes from " + menu.restaurant.name + "." : "Which preference would you like to adjust?");
    }
    if (/\b(?:track|status of|where is|cancel)\b.*\border\b/i.test(text)) {
      const references = text.match(/\b[0-9a-f]{8}-[0-9a-f-]{27,36}\b/gi) ?? [];
      const id = references.length === 1 ? z.uuid().safeParse(references[0]).data : state.lastOrderId;
      if (!id || references.length > 1 || (!references.length && /\border\s+(?:#|id\b|[a-z]*\d)/i.test(text))) {
        return end("Which order in your order history do you mean?");
      }
      output.order = await call("track_order", { order_id: id });
      state.lastOrderId = id;
      if (/cancel/i.test(text) && output.order.cancellable) {
        state.pending = { ...expiry(), kind: "cancel", orderId: id };
        return end("Cancel this order for ₹" + output.order.total + "?");
      }
      return end("Your order status is " + output.order.status + ".");
    }
    if (/^(?:(?:please |can i )?(?:show|view|check|see|what(?:'s| is) in) (?:me )?)?(?:the |my )?(?:cart|basket)[?.!]?$/i.test(text)) {
      await liveCart(); return end("Your cart totals ₹" + output.cart!.total + ".");
    }
    if (/^(?:please )?(?:checkout|check out|review(?: (?:my|the))?(?: order| cart)?|preview(?: my order)?|place (?:my|the) order)[.?!]?$/i.test(text)) return await preview();
    let command = editIntent(text);
    if (!command && active?.kind === "clarify") {
      const ref = input.selection?.ref ?? text;
      const options = active.action === "add" ? visible : (await liveCart()).items;
      const id = resolveReference(ref, options.filter(o => active.options.includes(o.dish_id)), null);
      if (id) command = { action: active.action, ref: id, quantity: active.quantity };
    }
    if (input.selection?.kind === "choice" && !command) return end("Which current option do you want to add?");
    if (command) {
      if (command.quantity < 1 || command.quantity > 50) return end("How many servings would you like, between 1 and 50?");
      const adding = command.action === "add";
      const lines = adding ? visible : (output.cart ?? await liveCart()).items;
      // A pronoun in a new or invalidated thread cannot acquire another thread's cart focus.
      const plain = /^(?:it|that|this|them|the quantity|my order)?$/i.test(command.ref);
      let dish = !adding && plain && !state.focus ? undefined : resolveReference(command.ref, lines, state.focus);
      const named = command.ref.replace(/^(?:the|a|an) /i, "");
      if (!dish && adding && !plain && !/\b(first|second|third|option|one|that|this|those|it|and|or|if|unless)\b/i.test(named)
        && !/^D\d+$/i.test(named) && named.length <= 100) {
        const found = await call("search_restaurants", { filters: { ...state.hard, query: named }, limit: 3 });
        choices(found.matches.filter(o => namedMatch(o.best.name, named)));
        if (output.offers.length === 1) dish = output.offers[0].best.dish_id;
        else if (output.offers.length) {
          state.pending = { kind: "clarify", action: "add", options: state.choices, quantity: command.quantity, ...expiry() };
          return end("Which restaurant's version of that dish would you like?");
        }
      }
      if (!dish) {
        if (command.action !== "swap" && command.action !== "double" && lines.length && command.quantity > 0 && command.quantity <= 50) {
          state.pending = { kind: "clarify", action: command.action, quantity: command.quantity, options: lines.slice(0, 3).map(o => o.dish_id), ...expiry() };
        }
        return end("Which dish do you mean" + (lines.length ? " — " + lines.slice(0, 3).map(o => o.name).join(", ") : "") + "?");
      }
      if (command.action === "swap") {
        const lessSpicy = /\b(?:less spicy|milder|lower spice)\b/i.test(command.replacement!);
        const query = command.replacement!.replace(/\b(?:something|a|the|less spicy|milder|lower spice|please)\b/gi, "").trim();
        await recordEdit(context, claim.turn, { operation: "find_replacement", source: dish, lessSpicy, expectedVersion: state.cartVersion });
        const menu = await call("get_menu", { restaurant_id: output.cart!.restaurant_id!, filters: { ...state.hard, query: query || undefined }, limit: 3 });
        const replacement = menu.dishes.find(d => d.dish_id !== dish);
        if (!replacement) return end("There is no matching replacement on this menu. Which other dish would you like?");
        return await edit("swap", dish, 1, { replacement: replacement.dish_id, lessSpicy });
      }
      const current = output.cart?.items.find(o => o.dish_id === dish)?.quantity ?? 0;
      if (command.action === "increment" || command.action === "double") return await edit("set", dish, command.action === "double" ? current * 2 : current + command.quantity);
      return await edit(command.action, dish, command.quantity);
    }

    const food = requestedFood(text);
    if (/^(?:please )?(?:order |find |show me )?(?:(?:something|anything)(?: nice| good| tasty)?|food)[.!?]?$/i.test(text)) return end("What dish or cuisine would you like?");
    const plan: Proposal | null = food && hasExplicitFoodIntent(text, food)
      ? { action: food.order ? "add" : "search", query: food.query, quantity: food.quantity, hard: {}, soft: {}, unresolved: [] }
      : await proposeIntent(text, signal, usage);
    if (!plan) throw new ChatError(503, "PROVIDER_UNAVAILABLE", "Genie could not interpret that request. Try again.");
    const needsClarification = plan.unresolved.length > 0 || plan.action === "clarify";
    if (needsClarification && !food?.query) return end("Which dish or preference would you like me to use?");
    for (const key of ["max_eta", "max_total", "max_price", "min_spice", "max_spice"] as const) {
      if (parsed.hard[key] !== undefined && plan.hard[key] !== undefined && parsed.hard[key] !== plan.hard[key]) return end("Which " + (key === "max_eta" ? "delivery deadline in minutes" : "limit") + " should I use?");
    }
    if ((plan.hard.diet && parsed.hard.diet && plan.hard.diet !== parsed.hard.diet)
      || (plan.target_id && !state.choices.includes(plan.target_id) && plan.target_id !== state.focus)) return end("Which dish and restrictions should I use?");
    if (food?.quantity && plan.quantity !== undefined && plan.quantity !== food.quantity) return end("How many servings would you like?");
    if (hot && plan.hard.min_spice === 4) delete plan.hard.min_spice;
    state.hard = mergeRestrictions(state.hard, plan.hard);
    state.soft = { ...state.soft, ...plan.soft };
    if (plan.action === "set" && /\b(?:bump|bring|adjust|raise|lower|cut|set|change|make)\b.*\b(?:to|at)\b/i.test(text)) {
      const wanted = requestedQuantity(text);
      if (!wanted || wanted !== plan.quantity) return end("How many servings should the selected dish have?");
      const cart = await liveCart();
      const target = cart.items.filter(line => text.toLowerCase().includes(line.name.toLowerCase()) || text.toUpperCase().includes(line.dish_id));
      const id = target.length === 1 ? target[0].dish_id
        : !target.length && /\b(?:it|that|those|this)\b/i.test(text) ? state.focus : null;
      if (!id || !cart.items.some(line => line.dish_id === id) || (plan.target_id && plan.target_id !== id)) return end("Which cart item should I change?");
      return await edit("set", id, wanted);
    }
    if (plan.action === "view") { await liveCart(); return end("Your cart totals ₹" + output.cart!.total + "."); }
    if (!["search", "add", "clarify"].includes(plan.action)) return end("Which dish or cart change do you want?");
    const query = food ? food.query : plan.query;
    const filters: Filters = { ...state.hard, query };
    if (state.soft.spice === "hot" && filters.max_spice === undefined) filters.min_spice = Math.max(4, filters.min_spice ?? 0);
    let result = await call("search_restaurants", { filters, limit: 3 });
    if (!result.matches.length && filters.min_spice !== state.hard.min_spice && calls + 1 < limit) {
      result = await call("search_restaurants", { filters: { ...state.hard, query }, limit: 3 });
      if (result.matches.length) {
        choices(result.matches);
        return end("I found milder options within your restrictions. Would you like one of these?");
      }
    }
    const eligible = result.matches.filter(o => (!food?.restaurant || normalizedName(o.restaurant.name) === normalizedName(food.restaurant))
      && (!food?.dish || namedMatch(o.best.name, food.dish)));
    choices(eligible);
    if (!eligible.length) {
      if (calls < limit) await liveCart();
      return end(query ? "I couldn't find an eligible match for " + query + ". Which dish or restaurant should I look for instead?" : "No dishes fit the current restrictions. Which preference would you like to adjust?");
    }
    if (needsClarification) return end("Which of these matching dishes would you like?");
    if (food?.order && (plan.action === "add" || plan.action === "search")) {
      if (!food.query && !Object.keys(state.hard).length && !Object.keys(state.soft).length) return end("Which dish or cuisine would you like?");
      await edit("add", eligible[0].best.dish_id, food.quantity);
      if (state.pending) return end("Replace all dishes in your current cart with this dish?");
      return await preview();
    }
    if (calls < limit) await liveCart();
    return end("I found " + (eligible.length === 1 ? "one match" : eligible.length + " matches") + " in your city.");
  } catch (error) {
    if (error instanceof UncertainEdit) throw error;
    if (controlStarted && !(error instanceof CommerceError) && !(error instanceof ChatError)) throw new UncertainEdit(usage);
    const known = error instanceof ChatError || error instanceof CommerceError;
    const code = known ? error.code : signal.aborted ? "TURN_INTERRUPTED" : "MCP_UNAVAILABLE";
    const message = known ? error.message : "The request was interrupted. Check your current cart before continuing.";
    output.error = { code, message, retryable: error instanceof CommerceError ? error.retryable : code === "PROVIDER_UNAVAILABLE" };
    return end(message);
  } finally {
    await client?.close();
  }
}
