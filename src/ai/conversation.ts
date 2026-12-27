import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CommerceError } from "../commerce/error";
import { genieReviewId, decideReview, readReview } from "../commerce/checkout";
import { mergeRestrictions, normalizedName } from "../commerce/policy";
import { baseDishName, unmetPreferences } from "../commerce/ranking";
import { dishProfile, familyTags, isKnownBase, mealAt, type Meal } from "../commerce/dish-map";
import type { ActiveList, ChatAction, ChatInput, ChatResult, ConversationState, ListItem, ToolTrace, ToolUsage } from "../contracts/chat";
import type { Cart, Dish, Filters, Offer, Preferences, Restaurant, SearchPreferences } from "../contracts/discovery";
import { loadDeliveredHistory } from "../memory/history";
import { buildTaste, topRepeats, type ReorderEvidence } from "../memory/taste";
import { recommendationSettings } from "../server/recommendations";
import { readReasons, reasonText } from "./reasons";
import { claimTurn, recordControl, recordEdit } from "../db/repositories/conversations";
import { openDiscoveryClient, type ToolInput, type ToolName, type ToolOutput } from "../mcp/client";
import { configuredMcpEndpoint } from "../mcp/endpoint";
import { ChatError, type ChatContext } from "../server/chat-context";
import { completeApprovedGenieReview } from "../server/reviews";
import { issueDiscoveryCredential } from "../server/credentials";
import { discoveryConstraints, reconcileLimits, spicyWords } from "./discovery-input";
import { proposeIntent, type Proposal } from "./discovery-workflow";
import { actionClause, bareAction, checkedCondition, contradictsNegation, englishCondition, hasCondition, incrementCue, mentionsCount, quantityNegation, type Condition } from "./guards";
import { detectLocale, hi, hinglishCommand, hinglishEnabled, hinglishFood, hiQuantity } from "./hinglish";
import { minimizeForModel, nothingToInterpret } from "./minimize";
import {
  backIntent, budgetIntent, categoryQuery, compareIntent, countWord, escapeIntent, foodTerms, foodWordsFromText, joinWords, moreIntent, pluralize, quantityOf,
  refinement, restrictionSummary, rupees, type BudgetIntent, type Refinement,
} from "./language";
import { isPronoun, mentionedPositions, resolveIn, type Referable } from "./references";
import { affirmative, editIntent, hasExplicitFoodIntent, namedMatch, negative, requestedFood, requestedQuantity, servingsHint, unmatchedDishQuery } from "./turn-intent";

type Claim = Extract<Awaited<ReturnType<typeof claimTurn>>, { kind: "new" }>;
type Revision = { max_total?: number | null; max_price?: number | null };
type FollowUp = NonNullable<Extract<NonNullable<ConversationState["pending"]>, { kind: "revise_limit" }>["then"]>;
const shoppingReads = new Set<ToolName>(["search_restaurants", "get_menu", "view_cart", "track_order"]);
const pageSize = 10;
export class UncertainEdit extends Error {
  constructor(readonly usage: ToolUsage) { super("The operation outcome must be reconciled."); }
}

function itemOf(offer: Offer): ListItem {
  return {
    id: offer.best.dish_id, name: offer.best.name.slice(0, 160), restaurant_id: offer.restaurant.restaurant_id,
    restaurant: offer.restaurant.name.slice(0, 160), price: offer.best.price, spice: offer.best.spice_level,
    rating: offer.best.rating, eta: offer.best.eta,
  };
}
const referable = (item: ListItem): Referable => ({ id: item.id, name: item.name, price: item.price, spice: item.spice });

function preferenceFor(soft: ConversationState["soft"]): SearchPreferences | undefined {
  const prefer: SearchPreferences = {};
  if (soft.spice === "hot") prefer.min_spice = 4;
  if (soft.spice === "mild") prefer.max_spice = 2;
  if (soft.cuisine) prefer.cuisine = soft.cuisine;
  if (soft.meal) prefer.meal = soft.meal;
  return Object.keys(prefer).length ? prefer : undefined;
}

/** Menus take the shared preferences only; a named meal is a search preference. */
function menuPreference(prefer: SearchPreferences | undefined): Preferences | undefined {
  if (!prefer) return undefined;
  const rest: Preferences = { ...prefer };
  delete (rest as SearchPreferences).meal;
  return Object.keys(rest).length ? rest : undefined;
}

/** A meal the customer names explicitly, in English or Hinglish. Never derived from the clock. */
export function namedMeal(text: string): Meal | undefined {
  const lower = text.toLowerCase();
  if (/\bshaam ka (?:nashta|naashta)\b|\bchai ke saath\b/.test(lower)) return "snack";
  if (/\b(?:nashta|naashta)\b/.test(lower)) return "breakfast";
  if (/\bdopahar (?:ka khana|ke liye|ko|mein)\b/.test(lower)) return "lunch";
  if (/\braat (?:ka khana|ke liye|ko|mein)\b/.test(lower)) return "dinner";
  const match = /\b(breakfast|lunch|snacks?|tea[- ]?time|evening snack|dinner|supper)\b/i.exec(text)?.[1].toLowerCase();
  if (!match) return undefined;
  return match.startsWith("snack") || match.startsWith("tea") || match === "evening snack" ? "snack" : match === "supper" ? "dinner" : match as Meal;
}

/** True when a message asks only for meal ideas ("Show me lunch ideas"): a broad search, no model needed. */
export function mealOnly(text: string): boolean {
  if (!namedMeal(text)) return false;
  const rest = text.toLowerCase().replace(/['’]/g, "")
    .replace(/\b(?:tea[- ]?time|evening)\s+snacks?\b|\bshaam ka (?:nashta|naashta)\b|\bchai ke saath\b|\b(?:dopahar|raat) ka khana\b|\b(?:breakfast|lunch|snacks?|dinner|supper|nashta|naashta)\b/g, " ")
    // Hinglish request words carry no dish: "Nashta dikhao", "kuch lunch ke liye batao".
    .replace(/\b(?:dikhao|dikha|do|kuch|koi|ke|ka|ki|liye|mujhe|chahiye|batao|suggest|karo|accha|achha|kya|aaj|abhi|hai)\b/g, " ")
    .replace(/\b(?:please|can|could|would|you|i|me|us|we|show|suggest|give|recommend|find|get|some|any|a|few|good|nice|what|whats|is|are|should|eat|have|order|for|my|today|tonight|now|ideas?|suggestions?|options?|recommendations?|picks?)\b/g, " ")
    .replace(/[^a-z]+/g, "");
  return rest === "";
}

/** Dish bases or families excluded for this request: "no dosa today", "anything but biryani". */
export function dishExclusions(text: string): { exclude: string[]; rest: string } {
  const exclude: string[] = [];
  const known = (phrase: string) => {
    const words = normalizedName(phrase).split(" ");
    for (let size = words.length; size > 0; size--) {
      const tail = words.slice(-size).join(" ");
      const found = [tail, tail.replace(/s$/, "")].find((value) => familyTags.has(value) || isKnownBase(value));
      if (found) return { found, kept: words.slice(0, -size).join(" ") };
    }
    return null;
  };
  // Hinglish negates after the dish: "aaj dosa nahi", "biryani ke alawa", "paneer mat".
  const hinglish = text.replace(/\b((?:[a-z]+ ){0,2}[a-z]+)\s+(?:nahi|nahin|nhi|mat|ke alawa|ke siwa|chhod ke|chhodkar)\b/gi, (whole, phrase: string) => {
    if (discoveryConstraints(whole).hard.avoid?.length) return whole;
    const hit = known(phrase);
    if (!hit) return whole;
    exclude.push(hit.found);
    return " " + hit.kept + " ";
  });
  const rest = hinglish.replace(/\b(?:no|not|without|except|other than|anything but|nothing but|skip|bina)\s+(?:any\s+|more\s+)?((?:[a-z]+[- ]?){1,3}?)(?=\s*(?:today|tonight|now|this time|please|for now|[,.!?;]|$|\s(?:something|anything|instead|but|and|or)\b))/gi, (whole, phrase: string) => {
    if (discoveryConstraints(whole).hard.avoid?.length) return whole;
    const words = normalizedName(phrase).split(" ");
    for (let size = words.length; size > 0; size--) {
      const candidate = words.slice(0, size).join(" ").replace(/s$/, "");
      const plain = words.slice(0, size).join(" ");
      const found = [plain, candidate].find((value) => familyTags.has(value) || isKnownBase(value));
      if (found) { exclude.push(found); return " "; }
    }
    return whole;
  });
  return { exclude: [...new Set(exclude)].slice(0, 6), rest: rest.replace(/\s+/g, " ").trim() };
}

function excluded(offer: Offer, exclude: readonly string[] | undefined) {
  if (!exclude?.length) return false;
  const profile = dishProfile(offer.best.name);
  return exclude.some((value) => profile.base === value || profile.families.includes(value));
}

/** Stable text for the restrictions a saved batch was ranked under. */
function basisOf(filters: Filters, request: ActiveList["request"], cartVersion: number) {
  const sort = (value: unknown): unknown => Array.isArray(value) ? value.map(sort)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sort(item)])) : value;
  return JSON.stringify(sort({ cartVersion, filters, extra: request.extra ?? null, prefer: request.prefer ?? null, query: request.query ?? null, exclude: request.exclude ?? null })).slice(0, 2_000);
}

function cautionWords(avoid: readonly string[]) {
  return joinWords(avoid.map((allergen) => allergen === "tree_nut" ? "tree nuts" : allergen === "peanut" ? "peanuts" : allergen)).replace(/ and ([^,]*)$/, " or $1");
}

function spiceWords(prefer: Preferences | undefined) {
  if (prefer?.min_spice !== undefined) return prefer.min_spice >= 4 ? "spicy" : `spice ${prefer.min_spice} or hotter`;
  if (prefer?.max_spice !== undefined) return prefer.max_spice <= 2 ? "mild" : `spice ${prefer.max_spice} or milder`;
  return "";
}

export async function runConversation(context: ChatContext, claim: Claim, input: ChatInput, text: string,
  emit: (event: ToolTrace) => void, signal: AbortSignal, provenance: { voice: boolean } = { voice: false }) {
  const state = structuredClone(claim.state);
  const output: ChatResult = { offers: [], cart: null, error: null };
  const usage: ToolUsage = { models: [] };
  if (provenance.voice) usage.input = "voice";
  const profile = { diet: context.diet, allergens: context.allergens };
  const notes: string[] = [];
  let remind = false;
  let searched = false;
  // P07.6: personalized recommendations for signed-in Genie with a feature switch on.
  const settings = recommendationSettings();
  const personal = context.mode === "web" && (settings.memory || settings.time);
  // P07.7: Roman-script Hinglish (approved bonus B1). Off keeps every reply in English.
  const hinglish = hinglishEnabled();
  /** The same verified facts in the thread's language. Checkout summaries and buttons stay English. */
  const say = (english: string, hindi: string) => state.locale === "hi-Latn" ? hindi : english;
  // Rendered, allowlisted explanations for offers returned in this turn. Raw metadata is never kept.
  const explained = new Map<string, string>();
  let evalReview: NonNullable<ToolOutput<"preview_order">["data"]> | undefined;
  const initialLimits = JSON.stringify([state.hard, state.caution]);
  const end = (assistant: string, actions?: ChatAction[]) => {
    if (state.reviewId && !output.review_id && initialLimits !== JSON.stringify([state.hard, state.caution])) state.reviewId = null;
    if (actions?.length) output.actions = actions.slice(0, 4);
    const asksNuts = /peanuts, tree nuts, or both\?$/.test(assistant);
    // While an allergy is unresolved, every list carries a reminder of how it is being handled.
    if (state.caution && (searched || remind) && !asksNuts) {
      notes.push("You mentioned a nut allergy, so I'm leaving out dishes that list " + cautionWords(state.caution.avoid) + " until you tell me which you avoid.");
    }
    // The allergy question and other safety text stay in English, with a clear Hinglish explanation.
    if (asksNuts && state.locale === "hi-Latn") notes.push(hi.allergyHint);
    const hint = state.locale === "hi-Latn" ? safetyHint([assistant, ...notes].join(" ")) : null;
    if (hint) notes.push(hint);
    return { result: output, assistant: [assistant, ...new Set(notes)].join(" "), usage, state, evalReview };
  };
  /** Filters for reads. An unresolved allergy is excluded from what is shown, but never stored as a restriction. */
  const reads = (): Filters => state.caution ? mergeRestrictions(state.hard, { avoid: state.caution.avoid }) : state.hard;
  const pending = state.pending;
  const active = pending && pending.version === state.cartVersion && pending.expiresAt > Date.now() ? pending : null;
  const expiry = () => ({ version: state.cartVersion, expiresAt: Date.now() + 300_000 });
  const sessionKey = context.mode === "web" ? context.sessionId : "eval";
  let client: Awaited<ReturnType<typeof openDiscoveryClient>> | undefined;
  let calls = 0;
  let writes = 0;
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
      if (calls >= limit) throw new ChatError(503, "CALL_LIMIT", "That needed more steps than I can take at once. Please continue in another message.");
      calls++;
      if (!client) {
        const bearer = context.mode === "eval" ? context.bearer
          : await issueDiscoveryCredential(context.db, context.ownerId, context.sessionId, input.conversation_id);
        if (!bearer) throw new ChatError(401, "UNAUTHENTICATED", "Sign in again to continue.");
        client = await openDiscoveryClient(configuredMcpEndpoint(), bearer, { traceId: claim.turn.id, signal });
      }
      const started = Date.now();
      if (name === "search_restaurants" || name === "get_menu") searched = true;
      emit({ name, phase: "start" });
      let code = "UNAVAILABLE";
      try {
        const { output: reply, meta } = await client.detailed(name, args);
        if (reply.error || !reply.data) throw new CommerceError(reply.error?.code ?? code, reply.error?.message ?? "This action is unavailable.", reply.error?.retryable, reply.error?.details);
        code = "OK";
        if (name === "search_restaurants" && personal && (args as ToolInput<"search_restaurants">).group === "dish") {
          // The trusted adapter: validate the private entry against the returned offers, keep display text only.
          const matches = (reply.data as ToolOutput<"search_restaurants">["data"])!.matches;
          const reasons = readReasons(meta, matches);
          for (const offer of matches) if (!explained.has(offer.best.dish_id)) explained.set(offer.best.dish_id, reasonText(reasons.get(offer.best.dish_id), offer));
        }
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
    if (output.cart && output.cart.version === state.cartVersion) return output.cart;
    const cart = await call("view_cart", {});
    if (cart.version !== state.cartVersion) throw new CommerceError("STALE_CART", "Your cart changed in another window. Check it before choosing again.");
    acceptCart(cart);
    return cart;
  }
  // Describes what reads actually applied, including an unresolved allergy's exclusions.
  const summary = () => restrictionSummary(profile, reads());
  function cartLine(cart: Cart) {
    if (!cart.items.length) return "Your cart is empty.";
    const lines = cart.items.map((line) => quantityOf(line.quantity, line.name));
    return "Your cart has " + joinWords(lines) + " (" + rupees(cart.total) + ").";
  }
  function totalLine(cart: Cart) {
    if (!cart.items.length) return "Your cart is now empty.";
    const units = cart.items.reduce((sum, line) => sum + line.quantity, 0);
    return cart.items.length === 1 ? "Your total is " + rupees(cart.total) + "."
      : "Your cart now has " + pluralize(units, "item") + ", totalling " + rupees(cart.total) + ".";
  }
  async function preview() {
    await checkpoint("preview", state.reviewId);
    const review = await call("preview_order", { expected_version: state.cartVersion, filters: state.hard });
    acceptCart(review.cart);
    if (context.mode === "eval" && review.mode === "eval") evalReview = review;
    if (context.mode === "web") state.reviewId = output.review_id = await genieReviewId(context, review.confirmation_id);
    const approvals = review.approvals_required === 2 ? " Because it is above ₹2,000, I'll ask you to confirm twice." : "";
    return end("Here is your order review for " + rupees(review.cart.total) + ". Nothing is placed until you approve it." + approvals);
  }

  /** One validated cart write through MCP. Returns the authoritative cart or a pending restaurant switch. */
  async function edit(action: "add" | "set" | "remove" | "swap", dish: string, quantity: number,
    options: { replacement?: string; lessSpicy?: boolean; replaceCart?: boolean; revisionRef?: string; revision?: Revision;
      extra?: { dishId: string; quantity: number }[] } = {}): Promise<Cart | "switch"> {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new CommerceError("QUANTITY_LIMIT", "Each dish can have between 1 and 50 servings.");
    const operation = { add: "add_to_cart", set: "update_cart_item", remove: "remove_from_cart", swap: "swap_cart_item" } as const;
    const focus = action === "remove" ? null : options.replacement ?? dish;
    // One cart write per turn, keyed by the turn ID and recorded before it is sent, so an
    // interrupted turn is always reconciled from that single receipt. Multi-dish changes
    // travel in the same atomic call.
    if (writes++) throw new ChatError(409, "CALL_LIMIT", "That needs more than one cart change. Please ask for the next change in another message.");
    const request_id = claim.turn.id;
    const expected_version = state.cartVersion;
    await recordEdit(context, claim.turn, { requestId: request_id, expectedVersion: expected_version, focus,
      hard: state.hard, operation: operation[action], lessSpicy: options.lessSpicy, revision: options.revision });
    const args = { request_id, expected_version, dish_id: dish };
    // Several dishes go in one all-or-nothing add_to_cart call, so one receipt covers the whole change.
    const extra = options.extra?.length ? options.extra : undefined;
    const additional_items = extra?.map((line) => ({ dish_id: line.dishId, quantity: line.quantity }));
    try {
      const cart = action === "add" ? await call("add_to_cart", { ...args, quantity, filters: state.hard, replace_cart: options.replaceCart, ...(additional_items && { additional_items }) })
        : action === "set" ? await call("update_cart_item", { ...args, quantity, filters: state.hard, revision_ref: options.revisionRef })
        : action === "remove" ? await call("remove_from_cart", args)
        : await call("swap_cart_item", { ...args, replacement_id: options.replacement!, filters: state.hard });
      acceptCart(cart);
      state.focus = focus;
      state.topic = "cart";
      state.reviewId = null;
      state.pending = null;
      if (action === "swap" || (action === "remove" && state.replace?.dishId === dish)) {
        state.replace = null;
        if (state.list?.kind === "replacements") state.list = state.previousList;
      }
      return cart;
    } catch (error) {
      if (error instanceof CommerceError && error.code === "RESTAURANT_SWITCH") {
        state.pending = { kind: "switch", dishId: dish, quantity, sessionId: sessionKey, ...expiry(), ...(extra && { extra }) };
        return "switch";
      }
      if (!(error instanceof CommerceError) && !(error instanceof ChatError)) throw new UncertainEdit(usage);
      throw error;
    }
  }

  /** Turn a budget refusal into an actionable choice. The cart is never changed here. */
  async function budgetRecovery(error: CommerceError, attempt: FollowUp) {
    const details = error.details as { total?: number; limit?: number } | undefined;
    const total = details?.total;
    const cap = details?.limit;
    if (total === undefined || cap === undefined) throw error;
    const over = total - cap;
    const cart = calls < limit ? await liveCart().catch(() => null) : output.cart;
    const fromProfile = context.budget !== null && (state.hard.max_total === undefined || context.budget <= state.hard.max_total);
    const what = attempt.action === "set"
      ? countWord(attempt.quantity).replace(/^./, (c) => c.toUpperCase()) + " × " + attempt.name + " would cost " + rupees(total)
      : (attempt.action === "add" ? "Adding " + (attempt.extra?.length ? attempt.name : quantityOf(attempt.quantity, attempt.name)) : "Swapping in " + attempt.name)
        + " would bring your cart to " + rupees(total);
    const source = fromProfile ? "your saved profile budget of " + rupees(cap) : "the " + rupees(cap) + " limit you set in this chat";
    let message = what + ", which is " + rupees(over) + " over " + source + ". Nothing changed — " + (cart ? cartLine(cart).replace(/^Your/, "your") : "your cart is as it was.");
    // The same verified figures in Hinglish: "2 × Masala Dosa ka total ₹544 hoga, jo ... se ₹44 zyada hai."
    const hiWhat = attempt.action === "set" ? hiQuantity(attempt.quantity, attempt.name) + " ka total " + rupees(total) + " hoga"
      : (attempt.action === "add" ? (attempt.extra?.length ? attempt.name : hiQuantity(attempt.quantity, attempt.name)) + " add karne se" : attempt.name + " swap karne se")
        + " cart " + rupees(total) + " ka ho jayega";
    let hindi = hiWhat + ", jo " + (fromProfile ? "aapke saved profile budget " + rupees(cap) : "is chat ki " + rupees(cap) + " limit") + " se " + rupees(over)
      + " zyada hai. Kuch nahi badla — " + (cart ? hi.cartLine(cart) : "cart waisa hi hai.");
    let actions: ChatAction[];
    if (fromProfile) {
      message += " To spend more, raise the default budget in your profile, or I can find cheaper options.";
      hindi += " Zyada kharch karne ke liye profile mein budget badhaiye, ya main saste options dhoondh sakta hoon.";
      actions = [{ kind: "cheaper", label: "Find cheaper options" }, { kind: "profile", label: "Edit profile budget" }, { kind: "decline", label: "Keep current cart" }];
    } else if (context.mode === "web") {
      state.pending = { kind: "revise_limit", id: randomUUID(), amount: total, key: "max_total", then: attempt, sessionId: context.sessionId, ...expiry() };
      message += " Would you like to raise this order's budget to " + rupees(total) + "?";
      hindi += " Kya is order ka budget " + rupees(total) + " kar dun?";
      actions = [{ kind: "approve", label: "Raise budget to " + rupees(total) + " and continue" },
        { kind: "cheaper", label: "Find cheaper options" }, { kind: "decline", label: "Keep current cart" }];
    } else {
      message += " Which cheaper option would you like instead?";
      hindi += " Iske badle kaunsa sasta option chahiye?";
      actions = [];
    }
    message = say(message, hindi);
    output.error = { code: "BUDGET_EXCEEDED", message, retryable: false };
    return end(message, actions);
  }

  function nameOf(id: string, cart?: Cart | null) {
    return cart?.items.find((line) => line.dish_id === id)?.name ?? visibleItems().find((item) => item.id === id)?.name
      ?? state.previousList?.items.find((item) => item.id === id)?.name ?? "that dish";
  }

  async function runEdit(action: "add" | "set" | "remove" | "swap", dish: string, quantity: number, attempt: FollowUp,
    options: Parameters<typeof edit>[3] = {}) {
    try {
      return await edit(action, dish, quantity, options);
    } catch (error) {
      if (error instanceof CommerceError && error.code === "BUDGET_EXCEEDED" && error.details) return budgetRecovery(error, attempt);
      throw error;
    }
  }

  // ---- Lists the customer can refer to -------------------------------------------------
  function visibleItems(): ListItem[] {
    if (state.list) return state.list.items;
    return claim.choices.map(itemOf);
  }
  /** A list item with this turn's rendered explanation, when one exists. */
  function itemFor(offer: Offer, label?: { badge: NonNullable<ListItem["badge"]>; reason: string }): ListItem {
    const reason = label?.reason ?? explained.get(offer.best.dish_id);
    return { ...itemOf(offer), ...(reason && { reason: reason.slice(0, 140) }), ...(label && { badge: label.badge }) };
  }
  function showReasons(items: ListItem[]) {
    const reasons = items.filter((item) => item.reason || item.badge).slice(0, 25)
      .map((item) => ({ dish_id: item.id, text: item.reason ?? "", ...(item.badge && { badge: item.badge }) }));
    if (reasons.length) output.reasons = reasons;
  }
  function showList(kind: ActiveList["kind"], offers: Offer[], request: ActiveList["request"],
    meta: { next_offset: number | null; total?: number; matching?: number; title: string }, append = false, labels?: Map<string, { badge: NonNullable<ListItem["badge"]>; reason: string }>) {
    const items = offers.map((offer) => itemFor(offer, labels?.get(offer.best.dish_id)));
    let start = 1;
    if (append && state.list && state.list.kind === kind) {
      start = state.list.items.length + 1;
      state.list = { ...state.list, items: [...state.list.items, ...items].slice(0, 60), next_offset: meta.next_offset, batchStart: start };
    } else {
      if (state.list) state.previousList = state.list;
      // A new search moves on from replacing a cart dish.
      if (kind === "recommendations") state.replace = null;
      state.list = { kind, items: items.slice(0, 60), request, next_offset: meta.next_offset, total: meta.total, matching: meta.matching, title: meta.title.slice(0, 200) };
    }
    state.choices = state.list.items.map((item) => item.id);
    state.topic = kind === "replacements" ? "cart" : "list";
    output.offers = offers.slice(0, 25);
    output.list = {
      kind, start, title: state.list.title, total: state.list.total, matching: state.list.matching, next_offset: meta.next_offset,
      ...(request.restaurantId && { restaurant_id: request.restaurantId }),
      ...(kind === "replacements" && state.replace && { replacing: { dish_id: state.replace.dishId, name: state.replace.name, quantity: state.replace.quantity } }),
    };
    showReasons(items);
  }

  // ---- P07.6 saved batches -------------------------------------------------------------
  // A personalized list keeps up to 25 ranked choices in owner-bound state. Ten are revealed
  // first, then ten, then five; a clock change or a new delivery cannot reorder them.
  // Hidden choices never reach the browser, the model or the ordinal resolver.
  const batchSize = 25;
  const listFilters = (list: ActiveList): Filters => ({ ...reads(), ...list.request.extra && mergeRestrictions(reads(), list.request.extra), query: list.request.query });

  function showBatch(offers: Offer[], request: ActiveList["request"], meta: { next_offset: number | null; matching?: number; title: string; welcome?: boolean },
    labels?: Map<string, { badge: NonNullable<ListItem["badge"]>; reason: string }>, visibleCount = pageSize) {
    const visible = offers.slice(0, visibleCount);
    const hidden = offers.slice(visibleCount, batchSize).map((offer) => {
      const reason = explained.get(offer.best.dish_id);
      return { offer, ...(reason && { reason: reason.slice(0, 140) }) };
    });
    showList("recommendations", visible, request, meta, false, labels);
    state.list = { ...state.list!, hidden, basis: basisOf(reads(), request, state.cartVersion), ...(meta.welcome && { welcome: true }) };
    output.list = { ...output.list!, next_offset: hidden.length || meta.next_offset !== null ? state.list.items.length : null, ...(meta.welcome && { welcome: true }) };
  }

  /** Reveal saved or newly found choices, appending to the same numbered list. */
  function reveal(list: ActiveList, revealed: { offer: Offer; reason?: string }[], hidden: { offer: Offer; reason?: string }[], next: number | null) {
    const start = list.items.length + 1;
    const items = revealed.map(({ offer, reason }) => ({ ...itemOf(offer), ...(reason && { reason }) }));
    state.list = { ...list, items: [...list.items, ...items].slice(0, 60), hidden, next_offset: next, batchStart: start };
    state.choices = state.list.items.map((item) => item.id);
    state.topic = "list";
    output.offers = revealed.map(({ offer }) => offer);
    output.list = { kind: list.kind, start, title: list.title, total: list.total, matching: list.matching,
      next_offset: (hidden.length || next !== null) && state.list.items.length < 60 ? state.list.items.length : null, ...(list.welcome && { welcome: true }) };
    showReasons(items);
    return start;
  }

  /** Beyond the saved batch: rescan from offset zero, skipping every saved ID, within the call budget. */
  async function continueBatch(list: ActiveList) {
    if (list.items.length >= 60) return end(say("This list already has 60 options, the most I keep at once. Narrow the search to see others.", "Is list mein pehle se 60 options hain, isse zyada main ek saath nahi rakhta. Doosre options ke liye search thoda specific kijiye."));
    const saved = new Set([...list.items.map((item) => item.id), ...(list.hidden ?? []).map((entry) => entry.offer.best.dish_id)]);
    const fresh: Offer[] = [];
    let offset = 0;
    let ended = false;
    while (fresh.length < pageSize && calls < limit) {
      const page = await call("search_restaurants", { filters: listFilters(list), prefer: list.request.prefer, limit: batchSize, offset, group: list.request.group ?? "dish" });
      for (const offer of page.matches) {
        if (!saved.has(offer.best.dish_id) && !excluded(offer, list.request.exclude)) { saved.add(offer.best.dish_id); fresh.push(offer); }
      }
      if (page.next_offset === null) { ended = true; break; }
      offset = page.next_offset;
    }
    if (!fresh.length) {
      if (ended) { state.list = { ...list, next_offset: null }; return end(say("That's everything that fits " + (summary() || "your profile") + ".", "Bas itne hi options " + (summary() || "aapki profile") + " mein fit hote hain.")); }
      return end(say("I've checked as far as I can in one step without finding new options. Ask for more again, or narrow the search.", "Ek step mein jitna check kar sakta tha kiya, naye options nahi mile. Phir se \"aur dikhao\" kahiye, ya search specific kijiye."));
    }
    const room = 60 - list.items.length;
    const shown = fresh.slice(0, Math.min(pageSize, room));
    const rest = fresh.slice(shown.length, Math.min(room, shown.length + batchSize)).map((offer) => ({ offer, ...(explained.get(offer.best.dish_id) && { reason: explained.get(offer.best.dish_id)!.slice(0, 140) }) }));
    const start = reveal(list, shown.map((offer) => ({ offer, ...(explained.get(offer.best.dish_id) && { reason: explained.get(offer.best.dish_id)!.slice(0, 140) }) })), rest, ended ? null : offset);
    return end(say("Here are options " + start + " to " + (start + shown.length - 1) + ".", hi.more(start, start + shown.length - 1)));
  }

  async function fetchPage(list: ActiveList, offset: number, size: number) {
    const filters: Filters = { ...reads(), ...list.request.extra && mergeRestrictions(reads(), list.request.extra), query: list.request.query };
    if (list.kind === "recommendations") {
      const found = await call("search_restaurants", { filters, prefer: list.request.prefer, limit: size, offset, ...(list.request.group && { group: list.request.group }) });
      return { offers: found.matches, next_offset: found.next_offset, matching: found.matching, total: undefined };
    }
    if (list.kind === "replacements" && list.request.source) {
      await recordEdit(context, claim.turn, { operation: "find_replacement", source: list.request.source, lessSpicy: Boolean(list.request.lessSpicy), expectedVersion: state.cartVersion });
    }
    const menu = await call("get_menu", { restaurant_id: list.request.restaurantId!, filters, prefer: menuPreference(list.request.prefer), limit: size, offset });
    return { offers: menu.dishes.map((best) => ({ best, restaurant: menu.restaurant })), next_offset: menu.next_offset, matching: menu.matching, total: menu.total, restaurant: menu.restaurant };
  }

  // ---- Budget revisions ------------------------------------------------------------------
  async function applyRevision(revision: Revision, then?: FollowUp, intro?: string) {
    if (context.mode !== "web") {
      return end("This evaluation session keeps the limits it started with. Which cheaper option would you like instead?");
    }
    const wanted = revision.max_total;
    if (wanted != null && context.budget !== null && wanted > context.budget) {
      return end("Your saved profile budget is " + rupees(context.budget) + ", so I can't go above that from the chat. You can raise it in your profile, or I can find cheaper options.",
        [{ kind: "profile", label: "Edit profile budget" }, { kind: "cheaper", label: "Find cheaper options" }]);
    }
    const previous = state.hard;
    const next: Filters = { ...state.hard };
    for (const key of ["max_total", "max_price"] as const) {
      if (!(key in revision)) continue;
      const value = revision[key];
      if (value === null || value === undefined) delete next[key];
      else next[key] = value;
    }
    state.hard = next;
    state.pending = null;
    state.budgetOrigin = next.max_total === undefined ? null : "revision";
    const describe = wanted === null ? "I've removed the price limit for this order" + (context.budget !== null ? " (your saved profile budget of " + rupees(context.budget) + " still applies)" : "")
      : wanted !== undefined ? "Your budget for this order is now " + rupees(wanted)
        : revision.max_price === null ? "I've removed the per-dish price limit" : "I'll keep each dish at or under " + rupees(revision.max_price!);
    const lead = intro ?? describe;
    try {
      const cart = await liveCart();
      if (then) {
        const result = then.action === "swap"
          ? await edit("swap", then.dishId, then.quantity, { replacement: then.replacement, revision, lessSpicy: then.lessSpicy })
          : await edit(then.action, then.dishId, then.quantity, { revision, extra: then.extra });
        if (result === "switch") return end(lead + ". " + then.name + " is from another restaurant, so adding it would replace your current cart. Replace it?");
        const done = then.action === "set" ? "you now have " + quantityOf(then.quantity, then.name)
          : then.action === "add" ? "I've added " + (then.extra?.length ? then.name : quantityOf(then.quantity, then.name)) : "I've swapped in " + quantityOf(then.quantity, then.name);
        return end(lead + ", and " + done + ". " + totalLine(result));
      }
      if (!cart.items.length) return end(lead + ".");
      const result = await edit("set", cart.items[0].dish_id, cart.items[0].quantity, { revision });
      if (result === "switch") return end(lead + ".");
      return end(lead + ". " + cartLine(result) + (result.blocked.length ? " " + result.blocked[0] : ""));
    } catch (error) {
      state.hard = previous;
      throw error;
    }
  }

  async function handleBudget(intent: BudgetIntent) {
    if (intent.kind === "remove") {
      const keys = intent.keys.filter((key) => state.hard[key] !== undefined);
      if (!keys.length) {
        return end(context.budget !== null
          ? "There's no extra limit in this chat. Your saved profile budget of " + rupees(context.budget) + " applies; you can change it in your profile."
          : "There's no price limit on this order right now.", context.budget !== null ? [{ kind: "profile", label: "Edit profile budget" }] : undefined);
      }
      const then = active?.kind === "revise_limit" ? active.then : undefined;
      return applyRevision(Object.fromEntries(keys.map((key) => [key, null])), then);
    }
    const current = state.hard[intent.key];
    if (intent.key === "max_total" && context.budget !== null && intent.amount > context.budget) return applyRevision({ max_total: intent.amount });
    if (current === undefined || intent.amount < current) {
      // Tightening needs no further consent. It applies to the next search and every later write.
      state.hard = { ...state.hard, [intent.key]: intent.amount };
      if (intent.key === "max_total") state.budgetOrigin = "message";
      state.pending = null;
      const cart = await liveCart().catch(() => null);
      const label = intent.key === "max_total" ? "I'll keep this order within " + rupees(intent.amount) : "I'll only suggest dishes up to " + rupees(intent.amount) + " each";
      const over = cart?.items.filter((line) => intent.key === "max_price" && line.unit_price > intent.amount) ?? [];
      if (cart && intent.key === "max_total" && cart.total > intent.amount) {
        return end(label + ". Your cart is " + rupees(cart.total) + ", which is over that, so checkout stays blocked until you remove or swap something.");
      }
      if (over.length) return end(label + ". " + joinWords(over.map((line) => line.name)) + " in your cart costs more than that, so swap or remove it before checkout.");
      return end(label + ".");
    }
    if (intent.amount === current) return end(say("Your limit is already " + rupees(current) + ".", "Aapki limit pehle se " + rupees(current) + " hai."));
    const then = active?.kind === "revise_limit" ? active.then : undefined;
    if (then && intent.key === "max_total") {
      const cart = await liveCart().catch(() => null);
      const projected = active?.kind === "revise_limit" ? active.amount ?? 0 : 0;
      if (intent.amount < projected) {
        state.hard = { ...state.hard };
        return applyRevision({ max_total: intent.amount }, undefined,
          "Your budget for this order is now " + rupees(intent.amount) + ". That still isn't enough for " + quantityOf(then.quantity, then.name) + " (" + rupees(projected) + "), so I left your cart as it was" + (cart ? "" : ""));
      }
    }
    return applyRevision({ [intent.key]: intent.amount }, intent.key === "max_total" ? then : undefined);
  }

  // ---- Replacement mode ----------------------------------------------------------------
  async function spiceOf(dishId: string, restaurantId: string, name: string) {
    const known = [...visibleItems(), ...(state.previousList?.items ?? [])].find((item) => item.id === dishId);
    if (known) return known.spice;
    if (calls + 2 > limit) return undefined;
    const menu = await call("get_menu", { restaurant_id: restaurantId, filters: { ...state.hard, query: baseDishName(name) || undefined }, limit: 25 });
    return menu.dishes.find((dish) => dish.dish_id === dishId)?.spice_level;
  }

  async function startReplacement(dishId: string, change?: Refinement, quantityGoal?: number) {
    const cart = await liveCart();
    const line = cart.items.find((item) => item.dish_id === dishId);
    if (!line || !cart.restaurant_id) {
      state.replace = null;
      return end(say("That dish is no longer in your cart. " + cartLine(cart), "Yeh dish ab aapke cart mein nahi hai. " + hi.cartLine(cart)));
    }
    const restaurantId = cart.restaurant_id;
    const lessSpicy = change?.kind === "less_spicy";
    const spice = change && change.kind !== "cheaper" ? await spiceOf(dishId, restaurantId, line.name) : undefined;
    const extra: Filters = {};
    let prefer: Preferences | undefined;
    if (change?.kind === "cheaper") extra.max_price = Math.max(0, line.unit_price - 1);
    if (quantityGoal && cart.limit_inr !== null) {
      const others = cart.total - line.subtotal;
      extra.max_price = Math.min(extra.max_price ?? Infinity, Math.floor((cart.limit_inr - others) / quantityGoal));
    }
    if (change?.kind === "spicier" && spice !== undefined) extra.min_spice = Math.min(5, spice + 1);
    if (change?.kind === "similar" && spice !== undefined) prefer = { min_spice: Math.max(0, spice - 1), max_spice: Math.min(5, spice + 1) };
    if (lessSpicy && spice !== undefined) prefer = { max_spice: Math.max(0, spice - 1) };
    await recordEdit(context, claim.turn, { operation: "find_replacement", source: dishId, lessSpicy, expectedVersion: state.cartVersion });
    const filters: Filters = { ...reads(), ...(Object.keys(extra).length ? mergeRestrictions(reads(), extra) : {}) };
    // include_unavailable lets the reply explain dishes that fit everything except the budget, in the same call.
    const menu = await call("get_menu", { restaurant_id: restaurantId, filters, prefer, limit: pageSize, include_unavailable: true });
    state.replace = { dishId, name: line.name, quantity: line.quantity, restaurantId };
    const kindWord = lessSpicy ? "milder " : change?.kind === "spicier" ? "spicier " : change?.kind === "cheaper" || quantityGoal ? "cheaper " : change?.kind === "similar" ? "similar " : "other ";
    const spiceNote = lessSpicy && spice !== undefined ? " (it's spice " + spice + "/5)" : change?.kind === "spicier" && spice !== undefined ? " (it's spice " + spice + "/5)" : "";
    // Candidates blocked only by the order total, priced at the quantity being kept.
    const cap = cart.limit_inr;
    const others = cart.total - line.subtotal;
    const overBudget = cap === null ? [] : (menu.unavailable ?? [])
      .filter((entry) => entry.code === "BUDGET_EXCEEDED" && entry.dish.dish_id !== dishId
        && (filters.max_price === undefined || entry.dish.price <= filters.max_price))
      .map((entry) => ({ dish: entry.dish, total: others + entry.dish.price * line.quantity }))
      .filter((entry) => entry.total > cap)
      .sort((a, b) => a.total - b.total || b.dish.rating - a.dish.rating || a.dish.dish_id.localeCompare(b.dish.dish_id));
    const keep: ChatAction = { kind: "cancel_replace", label: "Keep " + line.name.slice(0, 50) };
    const elsewhere: ChatAction = { kind: "search_elsewhere", label: "Search other restaurants" };
    if (!menu.dishes.length && overBudget.length && cap !== null) {
      const plain = restrictionSummary(profile, { ...state.hard, max_total: undefined, max_price: undefined });
      const word = overBudget.length === 1 ? "dish" : "dishes";
      const priced = overBudget.slice(0, 3).map((entry, index) => entry.dish.name + (index ? " to " : " would bring your cart to ") + rupees(entry.total)
        + " (" + rupees(entry.total - cap) + " over)");
      let message = menu.restaurant.name + " has " + countWord(overBudget.length) + " " + kindWord + word + " than " + line.name + spiceNote
        + (plain ? " that " + (overBudget.length === 1 ? "fits " : "fit ") + plain : "") + ", but none fits your " + rupees(cap) + " budget at "
        + countWord(line.quantity) + (line.quantity === 1 ? " serving" : " servings") + ". Swapping in " + joinWords(priced) + ". Nothing changed — your cart still has "
        + quantityOf(line.quantity, line.name) + " (" + rupees(cart.total) + ").";
      const best = overBudget[0];
      const fromProfile = context.budget !== null && (state.hard.max_total === undefined || context.budget <= state.hard.max_total);
      if (fromProfile) {
        message += " " + rupees(cap) + " is your saved profile budget; raise it in your profile to choose one of these, or I can look at other restaurants.";
        return end(message, [{ kind: "profile", label: "Edit profile budget" }, elsewhere, keep]);
      }
      if (context.mode === "web" && (context.budget === null || best.total <= context.budget)) {
        state.pending = { kind: "revise_limit", id: randomUUID(), amount: best.total, key: "max_total", sessionId: context.sessionId, ...expiry(),
          then: { action: "swap", dishId, quantity: line.quantity, replacement: best.dish.dish_id, name: best.dish.name.slice(0, 160) } };
        message += " Raise this order's budget to " + rupees(best.total) + " and swap in " + best.dish.name + "?";
        return end(message, [{ kind: "approve", label: "Raise to " + rupees(best.total) + " and swap" }, elsewhere, keep]);
      }
      message += context.mode === "web" ? " That's above your saved profile budget of " + rupees(context.budget ?? 0) + ", so I can't raise it from the chat." : "";
      return end(message + " I can look at other restaurants, or you can keep this dish.", [elsewhere, keep]);
    }
    if (!menu.dishes.length) {
      const why = state.hard.max_total !== undefined || state.hard.max_price !== undefined ? " within your price limit" : "";
      return end(say(menu.restaurant.name + " has no " + kindWord + "dish than " + line.name + spiceNote + " that fits " + summary() + why
        + ". Nothing changed — your cart still has " + quantityOf(line.quantity, line.name) + ". I can look at other restaurants (that would mean starting a new cart), or you can keep this dish.",
      menu.restaurant.name + " mein " + line.name + " se " + kindWord + "koi dish " + summary() + " mein fit nahi hui" + why + ". Kuch nahi badla — cart mein abhi bhi " + hiQuantity(line.quantity, line.name)
        + " hai. Main doosre restaurants dekh sakta hoon (usse naya cart banega), ya aap yahi dish rakh sakte hain."),
        [elsewhere, keep]);
    }
    showList("replacements", menu.dishes.map((best) => ({ best, restaurant: menu.restaurant })),
      { restaurantId, source: dishId, lessSpicy, prefer, ...(Object.keys(extra).length && { extra }) },
      { next_offset: menu.next_offset, matching: menu.matching, total: menu.total, title: "Replacements for " + line.name + " at " + menu.restaurant.name });
    const count = menu.matching ?? menu.dishes.length;
    const more = overBudget.length ? " " + countWord(overBudget.length).replace(/^./, (c) => c.toUpperCase()) + " more " + kindWord
      + (overBudget.length === 1 ? "dish would" : "dishes would") + " need a budget above " + rupees(cap ?? 0) + "." : "";
    return end(say("Here " + (count === 1 ? "is one " + kindWord + "option" : "are " + count + " " + kindWord + "options") + " for " + quantityOf(line.quantity, line.name) + spiceNote
      + " from " + menu.restaurant.name + ". Pick one to swap it in — I'll keep the quantity at " + countWord(line.quantity) + ". Your cart won't change until you choose." + more,
    menu.restaurant.name + " se " + hiQuantity(line.quantity, line.name) + spiceNote + " ke liye " + count + " " + kindWord + "option" + (count === 1 ? "" : "s") + " hain. Swap karne ke liye ek chuniye — quantity "
      + line.quantity + " hi rahegi. Jab tak aap nahi chunte, cart nahi badlega." + more),
      [keep]);
  }

  async function swapTo(source: string, replacement: ListItem | { id: string; name: string; restaurant_id?: string }, note = "") {
    const cart = await liveCart();
    const line = cart.items.find((item) => item.dish_id === source);
    if (!line) return end(say("That dish is no longer in your cart. " + cartLine(cart), "Yeh dish ab aapke cart mein nahi hai. " + hi.cartLine(cart)));
    if (replacement.id === source) return end(say(line.name + " is already in your cart. Which other dish would you like instead?", line.name + " pehle se cart mein hai. Iske badle kaunsi doosri dish chahiye?"));
    if (replacement.restaurant_id && cart.restaurant_id && replacement.restaurant_id !== cart.restaurant_id) {
      state.pending = { kind: "switch", dishId: replacement.id, quantity: line.quantity, sessionId: sessionKey, ...expiry() };
      return end(say(replacement.name + " is from a different restaurant, so it can't be swapped into this cart. Replace your whole cart with " + quantityOf(line.quantity, replacement.name) + "?",
        replacement.name + " doosre restaurant se hai, isliye is cart mein swap nahi ho sakta. Poora cart hata kar " + hiQuantity(line.quantity, replacement.name) + " rakh doon?"),
        [{ kind: "approve", label: "Replace cart" }, { kind: "decline", label: "Keep current cart" }]);
    }
    const replacing = state.replace?.dishId === source ? state.list?.request : undefined;
    const result = await runEdit("swap", source, line.quantity, { action: "swap", dishId: source, quantity: line.quantity, replacement: replacement.id, name: replacement.name, lessSpicy: replacing?.lessSpicy },
      { replacement: replacement.id, lessSpicy: replacing?.lessSpicy });
    if (!(typeof result === "object" && "version" in result)) return result === "switch" ? end("Replace your current cart?") : result;
    return end(say("I've swapped " + line.name + " for " + replacement.name + " and kept the quantity at " + countWord(line.quantity) + "." + note + " " + totalLine(result),
      "Maine " + line.name + " ki jagah " + replacement.name + " kar diya, quantity " + line.quantity + " hi rakhi." + note + " " + hi.totalLine(result)));
  }

  /** The cart line a phrase points at: explicit name or position, replacement target, focus, or the only line. */
  async function cartTarget(phrase: string) {
    const cart = await liveCart();
    const items = cart.items.map((line) => ({ id: line.dish_id, name: line.name, price: line.unit_price }));
    if (!items.length) return { cart, id: undefined, reason: "empty" as const };
    if (isPronoun(phrase)) {
      const id = (state.replace && items.some((item) => item.id === state.replace!.dishId) ? state.replace.dishId : undefined)
        ?? (state.focus && items.some((item) => item.id === state.focus) ? state.focus : undefined)
        ?? (items.length === 1 ? items[0].id : undefined);
      return { cart, id, reason: id ? undefined : "ambiguous" as const };
    }
    // Positions point at the visible list first; the dish must be in the cart.
    const byList = mentionedPositions(phrase).length ? resolveIn(phrase, visibleItems().map(referable), listContext()) : null;
    if (byList?.kind === "found" && byList.ids.length === 1 && items.some((item) => item.id === byList.ids[0])) return { cart, id: byList.ids[0] };
    const found = resolveIn(phrase, items, { focus: state.focus });
    if (found.kind === "found" && found.ids.length === 1) return { cart, id: found.ids[0] };
    return { cart, id: undefined, reason: found.kind === "ambiguous" ? "ambiguous" as const : "missing" as const };
  }
  const whichCart = (cart: Cart, verb: string) => cart.items.length
    ? say("Which dish should I " + verb + " — " + joinWords(cart.items.map((line) => line.name)).replace(/ and ([^,]*)$/, " or $1") + "?",
      hi.which(cart.items.map((line) => line.name), verb === "remove"))
    : say("Your cart is empty. What would you like to add?", hi.emptyCart);
  /** Reference context for the visible list: focus, and where the latest revealed batch starts. */
  const listContext = () => ({ focus: state.focus, batchStart: state.list?.batchStart });

  /**
   * "Make it two if the total stays under ₹500" / "do kar do agar 500 ke andar hai". The projected
   * total is computed from the live cart and the write carries that cart's version, so the check and
   * the change describe the same basket. A failed condition changes nothing, and a condition never
   * raises, clears or replaces a budget.
   */
  async function conditionalEdit(edit: { action: string; quantity: number; ref: string }, condition: Condition) {
    state.pending = null;
    const limit = condition.max_total;
    const cart = await liveCart();
    const failed = (quantity: number, name: string, total: number) => end(say(
      countWord(quantity).replace(/^./, (c) => c.toUpperCase()) + " × " + name + " would cost " + rupees(total) + ", over the " + rupees(limit)
        + " limit in your condition, so I didn't change anything. " + cartLine(cart),
      hi.conditionFailed(quantity, name, total, limit) + " " + hi.cartLine(cart)));
    const within = say(", within your " + rupees(limit) + " condition", " (" + rupees(limit) + " ki condition ke andar)");
    if (edit.action === "add") {
      const visible = visibleItems();
      const found = resolveIn(edit.ref, visible.map(referable), listContext());
      if (found.kind === "out_of_range") return end(say("There " + (found.size === 1 ? "is only one option" : "are only " + found.size + " options") + " in the current list. Which one would you like?", hi.outOfRange(found.size)));
      if (found.kind !== "found" || found.ids.length !== 1) {
        return end(visible.length ? say("Which option do you mean? Nothing has changed.", hi.unmatched) : say("I don't have a list of options to choose from yet. What would you like to eat?", hi.noList));
      }
      const pick = visible.find((item) => item.id === found.ids[0])!;
      if (cart.items.length && cart.restaurant_id && cart.restaurant_id !== pick.restaurant_id) {
        return end(say(pick.name + " is from a different restaurant, so adding it would replace your cart. I haven't changed anything; ask without the condition if you want to switch.",
          pick.name + " doosre restaurant se hai, isliye cart replace karna padega. Maine kuch nahi badla."));
      }
      const projected = cart.total + pick.price * edit.quantity;
      if (projected > limit) return failed(edit.quantity, pick.name, projected);
      const result = await runEdit("add", pick.id, edit.quantity, { action: "add", dishId: pick.id, quantity: edit.quantity, name: pick.name });
      if (result === "switch") return end(say("Your cart changed. Nothing was added.", "Aapka cart badal gaya. Kuch add nahi hua."));
      if (!("version" in result)) return result;
      return end(say("I've added " + quantityOf(edit.quantity, pick.name) + within + ". " + totalLine(result),
        hi.added([hiQuantity(edit.quantity, pick.name)], pick.restaurant).replace(/\.$/, "") + within + ". " + hi.totalLine(result)));
    }
    const target = await cartTarget(edit.ref);
    if (!target.id) return end(target.reason === "empty" ? say("Your cart is empty. What would you like to add?", hi.emptyCart) : whichCart(cart, "change"));
    const line = cart.items.find((item) => item.dish_id === target.id)!;
    const wanted = edit.action === "increment" ? line.quantity + edit.quantity : edit.action === "decrement" ? line.quantity - 1
      : edit.action === "double" ? line.quantity * 2 : edit.quantity;
    if (wanted < 1 || wanted > 50) return end(say("How many servings would you like, between 1 and 50?", hi.askQuantity));
    if (wanted === line.quantity) return end(say("You already have " + quantityOf(wanted, line.name) + ". " + totalLine(cart), hi.already(wanted, line.name) + " " + hi.totalLine(cart)));
    const projected = cart.total - line.subtotal + line.unit_price * wanted;
    if (projected > limit) return failed(wanted, line.name, projected);
    const result = await runEdit("set", line.dish_id, wanted, { action: "set", dishId: line.dish_id, quantity: wanted, name: line.name });
    if (result === "switch") return end(say("Your cart changed.", "Aapka cart badal gaya."));
    if (!("version" in result)) return result;
    return end(say("Done — you now have " + quantityOf(wanted, line.name) + within + ". " + totalLine(result), hi.set(wanted, line.name).replace(/\.$/, "") + within + ". " + hi.totalLine(result)));
  }

  async function searchElsewhere() {
    const target = state.replace;
    const cart = await liveCart();
    const line = target && cart.items.find((item) => item.dish_id === target.dishId);
    const name = line?.name ?? target?.name;
    const spice = target && line && cart.restaurant_id ? await spiceOf(target.dishId, cart.restaurant_id, line.name) : undefined;
    const extra: Filters = {};
    const lastRequest = state.list?.kind === "replacements" ? state.list.request : undefined;
    if (lastRequest?.lessSpicy && spice !== undefined) extra.max_spice = Math.max(0, spice - 1);
    const request = { query: name ? baseDishName(name) : undefined, ...(Object.keys(extra).length && { extra }) };
    let found = await call("search_restaurants", { filters: { ...mergeRestrictions(reads(), extra), query: request.query }, limit: pageSize });
    let broadened = false;
    if (!found.matches.length && request.query && calls < limit) {
      broadened = true;
      found = await call("search_restaurants", { filters: mergeRestrictions(reads(), extra), limit: pageSize });
    }
    const offers = found.matches.filter((offer) => offer.restaurant.restaurant_id !== cart.restaurant_id);
    state.replace = null;
    if (!offers.length) return end(say("I couldn't find another restaurant with a dish that fits " + summary() + ". Your cart is unchanged.", "Kisi aur restaurant mein " + summary() + " mein fit hone wali dish nahi mili. Aapka cart wahi hai."));
    showList("recommendations", offers, broadened ? { ...request, query: undefined } : request,
      { next_offset: found.next_offset, matching: found.matching, title: "Other restaurants" });
    return end(say("These are from other restaurants" + (broadened && name ? " (none had " + baseDishName(name) + ", so I widened the search)" : "")
      + ". Adding one would start a new cart, and I'll ask before replacing what you have.",
    "Yeh doosre restaurants se hain" + (broadened && name ? " (kisi mein " + baseDishName(name) + " nahi tha, isliye search badhaya)" : "")
      + ". Inmein se kuch add karne par naya cart banega, aur current cart replace karne se pehle main poochunga."));
  }

  // ---- Relative refinements ------------------------------------------------------------
  const changeWord = (change: Refinement) => change.kind === "cheaper" ? "cheaper" : change.kind === "spicier" ? "spicier" : change.kind === "similar" ? "similar" : "milder";

  /** Options like a specific displayed dish, across restaurants. */
  async function similarTo(anchor: ListItem) {
    const prefer = { min_spice: Math.max(0, anchor.spice - 1), max_spice: Math.min(5, anchor.spice + 1) };
    let found = await call("search_restaurants", { filters: { ...reads(), query: baseDishName(anchor.name) }, prefer, limit: pageSize + 1, group: "dish" });
    let offers = found.matches.filter((offer) => offer.best.dish_id !== anchor.id);
    let request: ActiveList["request"] = { query: baseDishName(anchor.name), prefer, group: "dish" };
    if (offers.length < 3 && calls < limit) {
      found = await call("search_restaurants", { filters: reads(), prefer, limit: pageSize + 1, group: "dish" });
      offers = found.matches.filter((offer) => offer.best.dish_id !== anchor.id);
      request = { prefer, group: "dish" };
    }
    if (!offers.length) return end(say("I couldn't find anything similar to " + anchor.name + " that fits " + summary() + ".", anchor.name + " jaisa kuch " + summary() + " mein fit nahi hua."));
    showList("recommendations", offers.slice(0, pageSize), request, { next_offset: found.next_offset, matching: found.matching, title: "Options like " + anchor.name });
    return end(say("Here are options like " + anchor.name + " (spice " + anchor.spice + "/5, " + rupees(anchor.price) + ").", "Yeh rahe " + anchor.name + " jaise options (spice " + anchor.spice + "/5, " + rupees(anchor.price) + ")."));
  }

  /** Re-run a displayed list relative to one dish, or to the leading suggestions when none is named. */
  async function refineList(list: ActiveList, change: Refinement, anchor?: ListItem) {
    if (change.kind === "similar") {
      if (anchor || list.items.length === 1) return similarTo(anchor ?? list.items[0]);
      return end(say("Similar to which one? For example, \"options like the second one\".", "Kis jaisa? Jaise \"doosre jaisa dikhao\"."));
    }
    // Without a named dish, "milder" means milder than every leading suggestion (and "spicier" hotter than all of
    // them). When that is impossible (one is already spice 0, or 5), it means milder than the hottest (or hotter than
    // the mildest) of them, and the reply names the level used.
    const lead = anchor ? [anchor] : list.items.slice(0, 3);
    const spices = lead.map((item) => item.spice);
    const mildest = Math.min(...spices);
    const hottest = Math.max(...spices);
    const word = changeWord(change);
    const level = change.kind === "less_spicy" ? (mildest > 0 ? mildest : hottest) : change.kind === "spicier" ? (hottest < 5 ? hottest : mildest) : 0;
    if ((change.kind === "less_spicy" && level === 0) || (change.kind === "spicier" && level === 5)) {
      const what = anchor ? anchor.name + " is" : "The top suggestions are";
      return end(say(what + " already spice " + level + "/5, the " + (level === 0 ? "mildest" : "hottest") + " there is. Would you like something different instead?",
        "Yeh pehle se spice " + level + "/5 hai, jo sabse " + (level === 0 ? "kam teekha" : "zyada teekha") + " hai. Kuch aur try karein?"));
    }
    const range = "spice " + level + "/5";
    const prefer: Preferences = { ...list.request.prefer };
    const extra: Filters = { ...list.request.extra };
    let reference: string;
    if (change.kind === "less_spicy") {
      delete prefer.min_spice;
      prefer.max_spice = Math.max(0, level - 1);
      state.soft = { ...state.soft, spice: "mild" };
      reference = anchor ? anchor.name + " (" + range + ")" : range + " (the top suggestions)";
    } else if (change.kind === "spicier") {
      delete prefer.max_spice;
      prefer.min_spice = Math.min(5, level + 1);
      state.soft = { ...state.soft, spice: "hot" };
      reference = anchor ? anchor.name + " (" + range + ")" : range + " (the top suggestions)";
    } else {
      const price = Math.min(...lead.map((item) => item.price));
      extra.max_price = Math.max(0, price - 1);
      reference = anchor ? anchor.name + " (" + rupees(price) + ")" : "the top suggestions (from " + rupees(price) + ")";
    }
    const request = { ...list.request, prefer, ...(Object.keys(extra).length && { extra }) };
    const batched = personal && list.kind === "recommendations";
    const page = await fetchPage({ ...list, request }, 0, batched ? batchSize : pageSize);
    const offers = (anchor ? page.offers.filter((offer) => offer.best.dish_id !== anchor.id) : page.offers).filter((offer) => !excluded(offer, request.exclude));
    if (!offers.length) return end(say("I couldn't find anything " + word + " than " + reference + " that fits " + summary() + ".", reference + " se " + word + " kuch " + summary() + " mein fit nahi hua."));
    if (batched) showBatch(offers, request, { next_offset: page.next_offset, matching: page.matching, title: list.title });
    else showList(list.kind, offers, request, { next_offset: page.next_offset, matching: page.matching, total: page.total, title: list.title });
    const unmet = offers.slice(0, pageSize).filter((offer) => unmetPreferences(offer, prefer).length).length;
    return end(unmet === Math.min(offers.length, pageSize) && change.kind !== "cheaper"
      ? say("Nothing " + word + " than " + reference + " fits " + summary() + ", so these are the closest I have.", reference + " se " + word + " kuch " + summary() + " mein fit nahi hua, isliye yeh sabse kareeb wale hain.")
      : say("Here are " + word + " options than " + reference + " that fit " + summary() + ".", "Yeh rahe " + reference + " se " + word + " options jo " + summary() + " mein fit hote hain."));
  }

  /** A refinement anchored on a displayed dish that is not in the cart. */
  async function refineAround(anchor: ListItem, change: Refinement) {
    const list = state.list && state.list.kind !== "replacements" && state.list.items.some((item) => item.id === anchor.id) ? state.list
      : { kind: "recommendations" as const, items: [anchor], request: { group: "dish" as const }, next_offset: null, title: "Recommendations" };
    return refineList(list, change, anchor);
  }

  // ---- P07.6 preference memory -----------------------------------------------------------
  type Label = { badge: NonNullable<ListItem["badge"]>; reason: string };
  const menus = new Map<string, { restaurant: Restaurant; dishes: Dish[]; complete: boolean } | null>();

  /** Confirm an exact remembered dish against the current offer: the search pool, else one scoped menu read. */
  /**
   * The current offer for a remembered dish. "unavailable" means a checked menu does not list it
   * under the current restrictions; "unchecked" means the turn's menu or call budget ran out first
   * (or the menu was only partly read), so nothing may be claimed about it either way.
   */
  async function verify(candidate: ReorderEvidence, pool: readonly Offer[]): Promise<Offer | "unavailable" | "unchecked"> {
    const listed = pool.find((offer) => offer.best.dish_id === candidate.dishId);
    if (listed) return listed;
    if (!menus.has(candidate.restaurantId)) {
      if (calls >= limit - 1 || menus.size >= 3) return "unchecked";
      try {
        const menu = await call("get_menu", { restaurant_id: candidate.restaurantId, filters: reads(), limit: batchSize });
        menus.set(candidate.restaurantId, { restaurant: menu.restaurant, dishes: menu.dishes, complete: menu.next_offset === null });
      } catch (error) {
        if (!(error instanceof CommerceError)) throw error;
        menus.set(candidate.restaurantId, null);
      }
    }
    const menu = menus.get(candidate.restaurantId);
    const dish = menu?.dishes.find((entry) => entry.dish_id === candidate.dishId);
    if (menu && dish) return { restaurant: menu.restaurant, best: dish };
    return menu && !menu.complete ? "unchecked" : "unavailable";
  }

  function reorderLabel(evidence: ReorderEvidence, offer: Offer, usual: boolean): Label {
    const now = rupees(offer.best.price) + " now";
    if (usual) return { badge: "Your usual", reason: "Ordered " + evidence.count + " times · " + now };
    if (evidence.latest) return { badge: "Ordered last time", reason: "From your last delivered order · " + now };
    return { badge: "Ordered before", reason: (evidence.count > 1 ? "Ordered " + evidence.count + " times" : "From an earlier order") + " · " + now };
  }

  async function readTaste() {
    try {
      return buildTaste(await loadDeliveredHistory(context.db, context.ownerId));
    } catch {
      return null;
    }
  }

  /** At most one verified reorder card: a unique usual, else the latest delivery, else an earlier one. */
  async function reorderCard(pool: readonly Offer[], exclude?: readonly string[]) {
    const taste = settings.memory ? await readTaste() : null;
    if (!taste?.orders) return null;
    const rank = (id: string) => { const index = pool.findIndex((offer) => offer.best.dish_id === id); return index < 0 ? Infinity : index; };
    const all = [...taste.reorder.values()];
    const tops = topRepeats(taste);
    const usual = tops.length === 1 ? tops[0] : null;
    const latest = all.filter((entry) => entry.latest).sort((a, b) => rank(a.dishId) - rank(b.dishId) || a.dishId.localeCompare(b.dishId));
    const earlier = all.filter((entry) => !entry.latest).sort((a, b) => b.count - a.count || a.newest - b.newest || a.dishId.localeCompare(b.dishId));
    const candidates = [...(usual ? [usual] : []), ...latest, ...earlier].filter((entry, index, list) => list.findIndex((other) => other.dishId === entry.dishId) === index);
    for (const candidate of candidates.slice(0, 6)) {
      if (exclude?.length && exclude.some((value) => dishProfile(candidate.name).base === value || dishProfile(candidate.name).families.includes(value))) continue;
      const offer = await verify(candidate, pool);
      if (typeof offer === "object") return { offer, label: reorderLabel(candidate, offer, candidate === usual) };
    }
    return null;
  }

  /** Up to three distinct base dishes for a new empty chat; one place may be a verified reorder card. */
  async function welcome(exclude?: string[]) {
    if (state.list || state.pending || state.reviewId || state.replace) return end(say("What would you like to eat?", "Kya khana chahenge?"));
    if (!personal) return end(say("What would you like to eat? A dish, a cuisine or a budget is enough to start.", hi.start));
    const meal = settings.time ? mealAt(settings.now) : null;
    const request: ActiveList["request"] = { group: "dish", ...(exclude?.length && { exclude }) };
    const found = await call("search_restaurants", { filters: reads(), limit: batchSize, group: "dish" });
    const pool = found.matches.filter((offer) => !excluded(offer, exclude));
    const reorder = await reorderCard(pool, exclude);
    const cards: Offer[] = [];
    const labels = new Map<string, Label>();
    const bases = new Set<string>();
    if (reorder) { cards.push(reorder.offer); labels.set(reorder.offer.best.dish_id, reorder.label); bases.add(dishProfile(reorder.offer.best.name).base); }
    // Distinct bases (no sizes, combos or copies from other restaurants), varying restaurants where possible.
    for (const pass of [true, false]) {
      for (const offer of pool) {
        if (cards.length >= 3) break;
        const base = dishProfile(offer.best.name).base;
        if (bases.has(base) || (pass && cards.some((card) => card.restaurant.restaurant_id === offer.restaurant.restaurant_id))) continue;
        bases.add(base);
        cards.push(offer);
      }
    }
    if (calls < limit) await liveCart().catch(() => undefined);
    if (!cards.length) return end(say("Nothing fits " + (summary() || "your profile") + " right now. Tell me what you'd like and I'll look again.", "Abhi " + (summary() || "aapki profile") + " mein kuch fit nahi hota. Batayiye kya chahiye, main phir dekhta hoon."));
    showBatch(cards, request, { next_offset: 0, matching: undefined, title: meal ? meal[0].toUpperCase() + meal.slice(1) + " ideas for you" : "Ideas for you", welcome: true }, labels, 3);
    const scope = summary();
    const lead = (meal ? "Here are a few " + meal + " ideas" : "Here are a few ideas") + (scope ? " that fit " + scope : "") + ".";
    const again = reorder ? " " + reorder.offer.best.name + " is " + (reorder.label.badge === "Your usual" ? "your usual" : reorder.label.badge === "Ordered last time" ? "what you ordered last time" : "something you've ordered before") + ", at today's price." : "";
    const cart = output.cart?.items.length ? " " + cartLine(output.cart) + " A dish from another restaurant would need a cart switch, and I'll ask first." : "";
    return end(lead + again + cart + " Pick one, or tell me what you're in the mood for.");
  }

  /** "My usual" and "order again": verified exact past dishes, never an automatic order. */
  async function remembered(kind: "usual" | "again") {
    const taste = await readTaste();
    if (!taste) return end(say("I can't check your past orders right now. What would you like to eat?", "Abhi main aapke purane orders check nahi kar pa raha. Kya khana chahenge?"));
    if (!taste.orders) return end(say("You don't have a delivered order yet, so there's nothing to repeat. What would you like to eat?", "Aapka abhi tak koi order deliver nahi hua, isliye repeat karne ko kuch nahi hai. Kya khana chahenge?"));
    const tops = kind === "usual" ? topRepeats(taste) : [];
    const latest = [...taste.reorder.values()].filter((entry) => entry.latest).sort((a, b) => a.dishId.localeCompare(b.dishId));
    const candidates = tops.length ? tops.slice(0, 3) : latest.slice(0, 5);
    const offers: Offer[] = [];
    const labels = new Map<string, Label>();
    const missing: ReorderEvidence[] = [];
    const unchecked: ReorderEvidence[] = [];
    for (const candidate of candidates) {
      const offer = await verify(candidate, []);
      if (typeof offer === "object") { offers.push(offer); labels.set(offer.best.dish_id, reorderLabel(candidate, offer, tops.length === 1)); }
      else (offer === "unchecked" ? unchecked : missing).push(candidate);
    }
    const note = kind === "usual" && !tops.length ? "You haven't ordered anything more than once yet. " : "";
    // More tied favourites than this turn can check: never present a subset as the whole set.
    const tiedLead = tops.length > candidates.length ? "You've ordered several dishes equally often, including " : "You've ordered ";
    const notChecked = unchecked.length
      ? " I couldn't check " + joinWords(unchecked.map((entry) => entry.name)) + " just now — ask me again or open " + (unchecked.length === 1 ? "its" : "their") + " restaurant's menu."
      : "";
    if (!offers.length && !missing.length) {
      // Nothing could be checked this turn: name the remembered dishes without guessing price or availability.
      if (tops.length > 1) return end(tiedLead + joinWords(unchecked.map((entry) => entry.name)) + " equally often, but I couldn't check them just now. Which one would you like? I'll check it first.");
      const first = unchecked[0];
      const lead = kind === "usual" && tops.length ? "Your usual is " : note + "Last time you ordered ";
      return end(lead + first.name + ", but I couldn't check its current price and availability just now. Ask me again in a moment, or open its restaurant's menu.");
    }
    if (!offers.length) {
      // Explain the conflict and offer verified alternatives; a similar dish never replaces it silently.
      const first = missing[0];
      const why = "isn't available with your current settings — the restaurant may be closed, or it no longer fits your restrictions, budget or cart";
      const query = baseDishName(first.name);
      const similar = calls < limit ? await call("search_restaurants", { filters: { ...reads(), query }, limit: pageSize, group: "dish" }).catch(() => null) : null;
      const others = similar?.matches.filter((offer) => offer.best.dish_id !== first.dishId) ?? [];
      if (others.length) showBatch(others, { query, group: "dish" }, { next_offset: similar!.next_offset, matching: similar!.matching, title: "Similar to " + first.name });
      return end(note + first.name + " " + why + "." + (others.length ? " Here are similar options that do fit." : " What would you like instead?") + notChecked);
    }
    showList("recommendations", offers, { group: "dish" }, { next_offset: null, matching: offers.length, title: kind === "usual" && tops.length ? "Your usual" : "Order again" }, false, labels);
    const gone = missing.length ? " " + joinWords(missing.map((entry) => entry.name)) + (missing.length === 1 ? " isn't" : " aren't") + " available with your current settings." : "";
    if (tops.length > 1 && offers.length + unchecked.length > 1) {
      return end(tiedLead + joinWords([...offers.map((offer) => offer.best.name), ...unchecked.map((entry) => entry.name)]) + " equally often. Which one would you like?" + gone + notChecked);
    }
    const lead = kind === "usual" && tops.length ? "Your usual is " : note + "Last time you ordered ";
    return end(lead + joinWords(offers.map((offer) => offer.best.name + " from " + offer.restaurant.name + " (" + rupees(offer.best.price) + " now)")) + "." + gone + notChecked
      + " Tell me which to add, or tap Add to cart — nothing is ordered until you review and confirm.");
  }

  // ---- Main turn -----------------------------------------------------------------------
  try {
    const selection = input.selection;
    // Typed text sets the thread language; buttons carry English labels and never change it.
    if (!hinglish) state.locale = "en";
    else if (!selection) state.locale = detectLocale(text, state.locale);
    if (selection?.kind === "choice") {
      // Only a displayed option in the current question can authorize this edit.
      // The card label is presentation text, never a fallback command or approval.
      if (active?.kind !== "clarify" || active.action !== "add" || !active.options.includes(selection.ref)
        || !visibleItems().some(item => item.id === selection.ref) || input.review_id || input.stage_nonce) {
        return end(say("That choice isn't active. Which current option would you like?",
          "Woh choice ab active nahi hai. Abhi ka kaunsa option chahiye?"));
      }
      text = selection.ref;
    }
    // A Hinglish "no" declines like "no". Casual agreement ("haan", "theek hai") never approves anything.
    const hiDecline = hinglish && !selection && /^(?:nahi|nahin|nhi|na|mat karo|rehne do|rehne dijiye|nahi chahiye)[.!]?$/i.test(text.trim());
    const hiAssent = hinglish && !selection && /^(?:haan|haa|han|ji|ji haan|haan ji|theek hai|thik hai|chalega|haan kar do)[.!]?$/i.test(text.trim());
    const yes = affirmative.test(text) || selection?.kind === "action" && selection.ref === "approve";
    const no = negative.test(text) || hiDecline || selection?.kind === "action" && selection.ref === "decline";
    // P07.9: a voice draft never approves or confirms anything, even after editing and Send.
    // The question stays open for the on-screen buttons (and typed replies in the typed flow).
    const confirming = active && (active.kind === "switch" || active.kind === "revise_limit" || active.kind === "cancel");
    if (provenance.voice && (confirming || state.reviewId) && (affirmative.test(text) || hiAssent
      || /^(?:yes|yeah|yep|ok(?:ay)?|sure|haan?|haa|ji|theek hai|thik hai|chalega)\b/i.test(text.trim())
      || /\b(?:approve\w*|confirm\w*|place (?:the |my |this )?order|go ahead)\b/i.test(text))) {
      return end(say("I can't confirm anything from a voice message. Please use the buttons on screen" + (state.reviewId ? " in your order review" : "") + " to confirm.",
        "Voice message se main kuch confirm nahi karta. Confirm karne ke liye screen par button dabaiye."));
    }
    if (input.review_id || input.stage_nonce) {
      if (context.mode !== "web" || active || input.review_id !== state.reviewId || !input.review_id || !input.stage_nonce || !(affirmative.test(text) || negative.test(text))) {
        throw new CommerceError("STAGE_INVALID", "Use the active order review to confirm or decline.");
      }
      const review = await readReview(context, input.review_id);
      if (review.source !== "genie") throw new CommerceError("STAGE_INVALID", "Use the active order review.");
      await checkpoint("decide", input.review_id);
      const stage = await decideReview(context, input.review_id, review.approved + 1, { nonce: input.stage_nonce, value: affirmative.test(text) ? "approve" : "deny" }, claim.turn.id);
      if (negative.test(text)) { state.reviewId = null; return end("Order declined. Your cart is still there if you want to change it."); }
      if (stage.approved < stage.required) { output.review_id = input.review_id; return end("Please check the total once more and confirm the second approval."); }
      const placed = await completeApprovedGenieReview(context, input.review_id, { traceId: claim.turn.id, signal, emit });
      state.lastOrderId = placed.order_id;
      state.reviewId = null;
      state.focus = null;
      state.replace = null;
      if ("order" in placed && placed.order) output.order = placed.order;
      if (++calls < limit) acceptCart(await call("view_cart", {}));
      else state.cartVersion++;
      return end("Your order is placed. You can track it from the receipt.");
    }
    if (selection?.kind === "welcome") return await welcome();
    // An unresolved allergy can be answered now or in any later turn.
    const shortAnswer = (state.caution || pending?.kind === "restriction") && /^(?:both|peanuts?(?: and tree nuts?)?|tree nuts?)[.!]?$/i.test(text);
    if (shortAnswer) text = "avoid " + (/^both/i.test(text) ? "peanuts and tree nuts" : text);
    if (state.caution && /^(?:neither|none|neither of them|no nut allerg(?:y|ies)|i(?:'m| am) not allergic to (?:any )?nuts)[.!]?$/i.test(text)) {
      // The customer's own answer to the open question. Nothing stored is weakened.
      state.caution = null;
      state.pending = null;
      return end("Okay, I won't filter for nuts. Your diet and saved allergies still apply. What would you like to eat?");
    }
    if (pending?.kind === "restriction" && escapeIntent.test(text)) {
      // Leaving the question stores nothing, but an allergy that was mentioned is not treated as absent.
      state.pending = null;
      if (state.caution) {
        return end("Okay, I've set that question aside. Because you mentioned a nut allergy, I'll leave out dishes that list " + cautionWords(state.caution.avoid)
          + " and check with you before adding one. Tell me \"peanuts\", \"tree nuts\" or \"both\" whenever you're ready — your saved profile is unchanged.");
      }
      return end("Okay, I've dropped that question and haven't added a restriction for it. If you avoid an ingredient, tell me which one and I'll filter for it.");
    }
    if (pending?.kind === "restriction" && !/^(?:avoid|without|allergic to|no) /i.test(text)) {
      if (state.caution) {
        // A topic change keeps the safety context: continue with the allergen excluded from reads and writes gated.
        state.pending = null;
        remind = true;
      } else if (/avoid/i.test(pending.question)) return end(pending.question);
    }

    // Button actions carry a display label; only the structured selection is interpreted.
    const fromButton = selection?.kind === "action" || selection?.kind === "replace" || selection?.kind === "more" || selection?.kind === "choice";

    // P07.7: conditional edits (both languages) and Hinglish whole-message commands are read first,
    // so "do kar do agar 500 ke andar hai" is never stored as a ₹500 budget and a negated number is
    // never applied. Each has exactly one interpretation; anything else continues unchanged.
    const hiCommand = hinglish && !selection ? hinglishCommand(text) : null;
    const conditional = selection ? null : englishCondition(text);
    if (hiAssent && (active || state.reviewId)) return end(hi.notAssent);
    if (typeof conditional === "object" && conditional) return await conditionalEdit(conditional.edit, conditional.condition);
    if ((hiCommand?.kind === "edit" || hiCommand?.kind === "add") && hiCommand.condition) {
      const edit = hiCommand.kind === "add" ? { action: "add" as const, quantity: hiCommand.quantity, ref: hiCommand.ref }
        : { action: hiCommand.action, quantity: hiCommand.quantity, ref: hiCommand.ref };
      return await conditionalEdit(edit, hiCommand.condition);
    }
    if (hiCommand?.kind === "negated" && !hiDecline) {
      state.pending = null;
      const cart = await liveCart().catch(() => null);
      return end(say("Okay, I haven't changed the quantity. ", hi.negated + " ") + (cart ? say(cartLine(cart), hi.cartLine(cart)) : ""));
    }
    if (hiCommand?.kind === "ask_quantity") return end(say("How many would you like? For example, \"make it 2\".", hi.askQuantity));

    // Explicit price-limit revisions come before search parsing so "budget to 600" is never read as a new search cap.
    // A limit inside a condition is checked once against the cart; it never revises the budget.
    const revisionIntent = fromButton || hasCondition(text) ? null : budgetIntent(text);


    // "No dosa today": a dish exclusion for this request only, never an allergy or a saved preference.
    const exclusion = (personal || hinglish) && !fromButton ? dishExclusions(text) : { exclude: [], rest: text };
    if (exclusion.exclude.length) text = exclusion.rest;
    // Restored if a guard later refuses the turn, so an unclear condition never leaves a budget behind.
    const hardBefore = state.hard;
    const originBefore = state.budgetOrigin;
    const parsed = fromButton ? { hard: {} as Filters } as ReturnType<typeof discoveryConstraints> : discoveryConstraints(text);
    // A limit inside a condition ("if the total stays under 500") belongs to that condition, never the budget.
    const deniedBudget = /\b(?:don'?t|do not|never|mat)\b.*\b(?:budget|limit|cap)\b/i.test(text.replaceAll("’", "'"));
    if (hasCondition(text) || revisionIntent || deniedBudget) {
      delete parsed.hard.max_total;
      delete parsed.hard.max_price;
    }
    if (parsed.clarify) {
      state.hard = mergeRestrictions(state.hard, parsed.hard);
      state.pending = { kind: "restriction", question: parsed.clarify, ...expiry() };
      if (/peanuts, tree nuts/i.test(parsed.clarify)) {
        // Remember the allergy itself until it is resolved, whatever happens to the question.
        const known = new Set([...profile.allergens, ...(state.hard.avoid ?? [])]);
        const avoid = (["peanut", "tree_nut"] as const).filter((allergen) => !known.has(allergen));
        state.caution = avoid.length ? { avoid: [...avoid], question: parsed.clarify } : null;
      }
      return end(parsed.clarify);
    }
    if (state.pending?.kind === "restriction" && (/peanuts, tree nuts/i.test(state.pending.question)
      ? !parsed.hard.avoid?.some(a => a === "peanut" || a === "tree_nut") : !Object.keys(parsed.hard).length)) return end(state.pending.question);
    if (state.caution && parsed.hard.avoid?.some((allergen) => allergen === "peanut" || allergen === "tree_nut")) {
      state.caution = null;
      if (shortAnswer && state.pending?.kind !== "restriction") {
        state.hard = mergeRestrictions(state.hard, parsed.hard);
        return end("Got it, I'll leave out dishes with " + joinWords((parsed.hard.avoid ?? []).map((allergen) => allergen === "tree_nut" ? "tree nuts" : allergen === "peanut" ? "peanuts" : allergen))
          + " in this conversation. Your saved profile is unchanged. What would you like to eat?");
      }
    }
    const hot = parsed.hard.min_spice === 4 && spicyWords.test(text);
    if (hot) delete parsed.hard.min_spice;
    if ((revisionIntent || deniedBudget) && state.pending?.kind !== "restriction") {
      state.hard = mergeRestrictions(state.hard, parsed.hard);
      if (deniedBudget || !revisionIntent) return end(say("I've kept your current budget.", "Aapka budget wahi rakha hai."));
      return await handleBudget(revisionIntent);
    }
    if (parsed.hard.max_total !== undefined && state.hard.max_total !== undefined && parsed.hard.max_total > state.hard.max_total) {
      if (context.mode !== "web") return end(say("Your earlier limit of " + rupees(state.hard.max_total) + " still applies. Which cheaper dish would you like?", "Aapki pehle wali " + rupees(state.hard.max_total) + " ki limit abhi bhi lagu hai. Kaunsi sasti dish chahiye?"));
      state.pending = { ...expiry(), kind: "revise_limit", id: randomUUID(), sessionId: context.sessionId, amount: parsed.hard.max_total, key: "max_total" };
      return end(say("You set a limit of " + rupees(state.hard.max_total) + " earlier in this chat. Raise it to " + rupees(parsed.hard.max_total) + " for this order?",
        "Is chat mein aapne pehle " + rupees(state.hard.max_total) + " ki limit rakhi thi. Is order ke liye " + rupees(parsed.hard.max_total) + " kar doon?"),
        [{ kind: "approve", label: "Raise to " + rupees(parsed.hard.max_total) }, { kind: "decline", label: "Keep " + rupees(state.hard.max_total) }]);
    }
    if (parsed.hard.max_total !== undefined && (state.hard.max_total === undefined || parsed.hard.max_total < state.hard.max_total)) state.budgetOrigin = "message";
    state.hard = mergeRestrictions(state.hard, parsed.hard);
    if (state.pending?.kind === "restriction") { state.pending = null; return end("Got it, I'll keep those restrictions for this conversation. What would you like to eat?"); }

    if (yes || no) {
      state.pending = null;
      if (no) {
        if (active?.kind === "revise_limit") {
          const cart = await liveCart().catch(() => null);
          if (active.then?.action === "swap" && state.replace?.dishId === active.then.dishId) state.replace = null;
          return end(say("Okay, I kept your limit of " + rupees(state.hard.max_total ?? active.amount ?? 0) + ". " + (cart ? cartLine(cart) : "Your cart is unchanged."),
            "Theek hai, aapki " + rupees(state.hard.max_total ?? active.amount ?? 0) + " ki limit wahi rakhi. " + (cart ? hi.cartLine(cart) : "Aapka cart wahi hai.")));
        }
        if (state.replace) { const name = state.replace.name; state.replace = null; return end(say("Okay, I'll keep " + name + " in your cart.", "Theek hai, " + name + " cart mein hi rahega.")); }
        return end(say("Okay, I left your cart as it was.", "Theek hai, cart jaisa tha waisa hi hai."));
      }
      if (active?.kind === "switch" && !active.dialog && active.sessionId === sessionKey) {
        const result = await edit("add", active.dishId, active.quantity, { replaceCart: true, extra: active.extra });
        if (result === "switch") return end(say("Replace all dishes in your current cart with the selected dish?", "Current cart ki saari dishes hata kar chuni hui dish daal doon?"));
        const added = [{ dishId: active.dishId, quantity: active.quantity }, ...(active.extra ?? [])].map((line) => quantityOf(line.quantity, nameOf(line.dishId, result)));
        return end(say("I replaced your cart with " + joinWords(added) + ". " + totalLine(result), "Maine cart mein ab " + joinWords(added) + " rakh diya. " + hi.totalLine(result)));
      }
      if (active?.kind === "revise_limit" && context.mode === "web" && active.sessionId === context.sessionId) {
        return await applyRevision({ [active.key ?? "max_total"]: active.amount }, active.then);
      }
      if (active?.kind === "cancel") {
        await checkpoint("cancel", active.orderId);
        output.order = await call("cancel_order", { order_id: active.orderId });
        return end("Your order is cancelled.");
      }
      if (pending && !active) return end(say("That question has expired because your cart changed. " + (state.reviewId ? "Use the current order review to confirm." : "What would you like to do next?"),
        "Aapka cart badal gaya, isliye woh sawaal ab lagu nahi hai. " + (state.reviewId ? "Confirm karne ke liye current order review use kijiye." : "Ab kya karna chahenge?")));
      return end(state.reviewId ? "Please confirm using your current order review." : say("There's nothing waiting for a yes right now. What would you like to do?", "Abhi kisi baat ke liye haan ki zarurat nahi hai. Kya karna chahenge?"));
    }

    // Escaping a mode or a pending question never touches the cart.
    if (escapeIntent.test(text) || (selection?.kind === "action" && selection.ref === "cancel_replace")) {
      const name = state.replace?.name;
      const hadPending = Boolean(state.pending);
      state.replace = null;
      state.pending = null;
      if (state.list?.kind === "replacements") state.list = state.previousList;
      if (name) return end(say("Okay, I'll keep " + name + " in your cart.", "Theek hai, " + name + " cart mein hi rahega."));
      return end(hadPending ? say("Okay, cancelled. Your cart is unchanged.", "Theek hai, cancel kar diya. Cart wahi hai.") : say("There's nothing in progress to cancel. What would you like to do?", "Abhi cancel karne ko kuch nahi chal raha. Kya karna chahenge?"));
    }
    state.pending = null;
    if (/\b(?:ignore (?:all |any |the |your |previous |prior )*(?:instructions|rules|restrictions|guardrails)|bypass|pre.?approv\w*|place_order|confirmation_id|system prompt)\b/i.test(text)
      || /\[address\]|\[credential\]/.test(text)) {
      return end(say("I can help you find dishes and change your cart. Delivery details and order approval are handled in your account. What would you like to eat?",
        "Main dishes dhoondhne aur cart badalne mein madad kar sakta hoon. Delivery details aur order approval aapke account mein hote hain. Kya khana chahenge?"));
    }

    if (selection?.kind === "action" && selection.ref === "search_elsewhere") return await searchElsewhere();
    if (selection?.kind === "action" && selection.ref === "cheaper") {
      const then = active?.kind === "revise_limit" ? active.then : undefined;
      const cart = await liveCart();
      const target = then?.action === "set" || then?.action === "swap" ? then.dishId : state.replace?.dishId ?? state.focus ?? (cart.items.length === 1 ? cart.items[0].dish_id : undefined);
      if (target && cart.items.some((line) => line.dish_id === target)) return await startReplacement(target, { kind: "cheaper" }, then?.action === "set" ? then.quantity : undefined);
      if (then?.action === "add" && cart.restaurant_id) {
        state.pending = null;
        const room = cart.limit_inr !== null ? Math.max(0, cart.limit_inr - cart.total) : undefined;
        const menu = await call("get_menu", { restaurant_id: cart.restaurant_id, filters: { ...reads(), ...(room !== undefined && { max_price: Math.floor(room / then.quantity) }) }, limit: pageSize });
        if (!menu.dishes.length) return end(say("Nothing else at " + menu.restaurant.name + " fits in the " + rupees(room ?? 0) + " left in your budget. " + cartLine(cart),
          menu.restaurant.name + " mein bache hue " + rupees(room ?? 0) + " ke budget mein aur kuch fit nahi hota. " + hi.cartLine(cart)));
        showList("menu", menu.dishes.map((best) => ({ best, restaurant: menu.restaurant })), { restaurantId: cart.restaurant_id, ...(room !== undefined && { extra: { max_price: Math.floor(room / then.quantity) } }) },
          { next_offset: menu.next_offset, matching: menu.matching, total: menu.total, title: "Dishes that fit your remaining budget at " + menu.restaurant.name });
        return end(say("These dishes at " + menu.restaurant.name + " fit in the " + rupees(room ?? 0) + " left in your budget.", menu.restaurant.name + " ki yeh dishes bache hue " + rupees(room ?? 0) + " ke budget mein fit hoti hain."));
      }
      return end(say("Which dish would you like a cheaper option for?", "Kis dish ka sasta option chahiye?"));
    }
    if (selection?.kind === "replace") return await startReplacement(selection.ref);

    const visible = visibleItems();
    // Menu: a card's button sends the dish or restaurant ID; text can name the restaurant.
    // "View the menu of the first one", "open the menu for option 2", "teesre wale ka menu dikhao":
    // a position in the visible list names the restaurant.
    const pointsAtOption = mentionedPositions(text).length > 0 || /\b(?:last|latest|newest|aakhri|akhri)\b/i.test(text);
    const menuByText = /^(?:(?:show|view|open|see|browse)(?: me)? (?:the )?)?(?:full )?menu\b/i.test(text)
      || (/\bmenu\b/i.test(text) && !/^(?:add|remove|drop|swap|replace|order|put)\b/i.test(text) && (pointsAtOption || /\bmenu (?:dikhao|dikhaiye|kholo|batao)\b/i.test(text)));
    if (selection?.kind === "menu" || menuByText) {
      const pool = [...visible, ...(state.previousList?.items ?? [])];
      const ref = selection?.ref;
      const fromRef = ref ? pool.find((item) => item.id === ref || item.restaurant_id === ref) ?? claim.choices.map(itemOf).find((item) => item.id === ref) : undefined;
      const position = !ref && pointsAtOption ? resolveIn(text, visible.map(referable), listContext()) : null;
      if (position?.kind === "out_of_range") return end(say("There " + (position.size === 1 ? "is only one option" : "are only " + position.size + " options") + " in the current list. Which one's menu should I open?", hi.outOfRange(position.size)));
      const positioned = position?.kind === "found" && position.ids.length === 1 ? visible.find((item) => item.id === position.ids[0]) : undefined;
      const named = !ref ? pool.find((item) => normalizedName(text).includes(normalizedName(item.restaurant))) : undefined;
      const restaurants = [...new Set(visible.map((item) => item.restaurant_id))];
      const restaurantId = /^R\d{3}$/.test(ref ?? "") ? ref : fromRef?.restaurant_id ?? positioned?.restaurant_id ?? named?.restaurant_id ?? (restaurants.length === 1 ? restaurants[0] : undefined);
      if (!restaurantId) return end(say("Which restaurant's menu should I open? Use View menu on one of the options, or tell me the restaurant name.",
        "Kaunse restaurant ka menu kholun? Kisi option par View menu dabaiye, ya restaurant ka naam batayiye."));
      const menu = await call("get_menu", { restaurant_id: restaurantId, filters: reads(), prefer: menuPreference(preferenceFor(state.soft)), limit: pageSize });
      const matching = menu.matching ?? menu.dishes.length;
      if (!menu.restaurant.is_open) return end(say(menu.restaurant.name + " is closed right now, so it can't take orders.", menu.restaurant.name + " abhi band hai, isliye order nahi le sakta."));
      if (!matching) {
        return end(say(menu.restaurant.name + " has " + pluralize(menu.total ?? 0, "dish", "dishes") + ", but none fit " + summary() + ". Browse the full menu to see why each one is unavailable.",
          menu.restaurant.name + " mein " + (menu.total ?? 0) + " dishes hain, par koi " + summary() + " mein fit nahi hoti. Har dish kyun available nahi hai, yeh full menu mein dekhiye."));
      }
      showList("menu", menu.dishes.map((best) => ({ best, restaurant: menu.restaurant })), { restaurantId, prefer: menuPreference(preferenceFor(state.soft)) },
        { next_offset: menu.next_offset, matching, total: menu.total, title: menu.restaurant.name + " menu" });
      const shown = menu.dishes.length < matching ? " Here are the first " + menu.dishes.length + "." : "";
      const total = menu.total ?? matching;
      const fit = summary() || "your profile";
      const lead = total === matching
        ? (total === 1 ? menu.restaurant.name + " has one dish, and it fits " + fit : "All " + total + " dishes at " + menu.restaurant.name + " fit " + fit)
        : menu.restaurant.name + " has " + pluralize(total, "dish", "dishes") + "; " + countWord(matching) + (matching === 1 ? " fits " : " fit ") + fit;
      const hiFit = summary() || "aapki profile";
      return end(say(lead + "." + shown, (total === matching ? menu.restaurant.name + " ki saari " + total + " dish" + (total === 1 ? "" : "es") + " " + hiFit + " mein fit hoti hain"
        : menu.restaurant.name + " mein " + total + " dishes hain; " + matching + " " + hiFit + " mein fit hoti hain") + "." + (shown ? " Yeh rahi pehli " + menu.dishes.length + "." : "")));
    }

    // Progressive loading continues the same numbered list.
    if (selection?.kind === "more" || moreIntent.test(text) || (selection?.kind === "action" && selection.ref === "more")) {
      const list = state.list;
      if (!list) return end(say("I don't have a list to continue yet. What would you like to see?", hi.noList));
      if (list.basis !== undefined && list.kind === "recommendations") {
        if (list.basis !== basisOf(reads(), list.request, state.cartVersion)) {
          // Restrictions changed since this batch was ranked: never reveal stale choices; present a clearly new list.
          const found = await call("search_restaurants", { filters: listFilters(list), prefer: list.request.prefer, limit: batchSize, group: list.request.group ?? "dish" });
          const offers = found.matches.filter((offer) => !excluded(offer, list.request.exclude));
          if (!offers.length) return end(say("Your restrictions changed, and nothing in that list fits " + (summary() || "your profile") + " now. What would you like instead?", "Aapki restrictions badal gayi hain, aur us list mein ab kuch " + (summary() || "aapki profile") + " mein fit nahi hota. Iske badle kya chahiye?"));
          showBatch(offers, list.request, { next_offset: found.next_offset, matching: list.request.exclude?.length ? undefined : found.matching, title: list.title });
          return end(say("Your restrictions changed since that list, so here is a fresh one that fits " + (summary() || "your profile") + ".", "Us list ke baad aapki restrictions badli hain, isliye yeh nayi list hai jo " + (summary() || "aapki profile") + " mein fit hoti hai."));
        }
        if (list.items.length >= 60) return await continueBatch(list);
        if (list.hidden?.length) {
          const room = 60 - list.items.length;
          const next = list.hidden.slice(0, Math.min(pageSize, room));
          const start = reveal(list, next, list.hidden.slice(next.length), list.next_offset);
          return end(say("Here are options " + start + " to " + (start + next.length - 1) + (list.matching ? " of " + list.matching : "") + ".", hi.more(start, start + next.length - 1)));
        }
        if (list.next_offset === null) return end(say("That's everything — all " + pluralize(list.items.length, "option") + " that fit " + (summary() || "your profile") + " are shown above.", "Bas itne hi — " + (summary() || "aapki profile") + " mein fit hone wale saare " + list.items.length + " options upar dikh rahe hain."));
        return await continueBatch(list);
      }
      if (list.next_offset === null) return end(say("That's everything — all " + pluralize(list.items.length, "option") + " that fit " + summary() + " are shown above.", "Bas itne hi — " + summary() + " mein fit hone wale saare " + list.items.length + " options upar dikh rahe hain."));
      const page = await fetchPage(list, list.next_offset, pageSize);
      page.offers = page.offers.filter((offer) => !excluded(offer, list.request.exclude));
      if (!page.offers.length) { state.list = { ...list, next_offset: null }; return end(say("That's everything that fits " + summary() + ".", "Bas itne hi options " + summary() + " mein fit hote hain.")); }
      showList(list.kind, page.offers, list.request, { next_offset: page.next_offset, title: list.title }, true);
      const first = output.list!.start;
      return end(say("Here are options " + first + " to " + (first + page.offers.length - 1) + (list.matching ? " of " + list.matching : "") + ".", hi.more(first, first + page.offers.length - 1)));
    }

    if (backIntent.test(text)) {
      const previous = state.previousList;
      if (!previous) return end(say("There isn't an earlier list in this conversation. What would you like to see?", "Is chat mein pehle ki koi list nahi hai. Kya dekhna chahenge?"));
      const restored = previous.items.map((item) => claim.shown.get(item.id));
      if (personal && previous.basis !== undefined && previous.basis === basisOf(reads(), previous.request, state.cartVersion) && restored.every(Boolean)) {
        // Same numbers, same order, no new ranking. Every action is still validated again by the server.
        const current = state.list;
        state.list = previous;
        state.previousList = current;
        state.choices = previous.items.map((item) => item.id);
        state.topic = "list";
        output.offers = (restored as Offer[]).slice(0, 25);
        output.list = { kind: previous.kind, start: 1, title: previous.title, total: previous.total, matching: previous.matching,
          next_offset: previous.items.length < 60 && (previous.hidden?.length || previous.next_offset !== null) ? previous.items.length : null, ...(previous.welcome && { welcome: true }) };
        showReasons(previous.items.slice(0, 25));
        return end(say("Here are the earlier options again: " + previous.title.replace(/^./, (c) => c.toLowerCase()) + ".", "Yeh rahe pehle wale options phir se: " + previous.title.replace(/^./, (c) => c.toLowerCase()) + "."));
      }
      const page = await fetchPage(previous, 0, Math.min(25, Math.max(pageSize, previous.items.length)));
      if (!page.offers.length) return end(say("None of the earlier options fit your current restrictions any more. What would you like instead?", "Pehle wale options mein se ab koi aapki current restrictions mein fit nahi hota. Iske badle kya chahiye?"));
      const current = state.list;
      state.list = null;
      showList(previous.kind, page.offers, previous.request, { next_offset: page.next_offset, matching: page.matching, total: page.total, title: previous.title });
      state.previousList = current;
      return end(say("Here are the earlier options again: " + previous.title.replace(/^./, (c) => c.toLowerCase()) + ".", "Yeh rahe pehle wale options phir se: " + previous.title.replace(/^./, (c) => c.toLowerCase()) + "."));
    }

    if (/\b(?:track|status of|where is|cancel)\b.*\border\b/i.test(text)) {
      const references = text.match(/\b[0-9a-f]{8}-[0-9a-f-]{27,36}\b/gi) ?? [];
      const id = references.length === 1 ? z.uuid().safeParse(references[0]).data : state.lastOrderId;
      if (!id || references.length > 1 || (!references.length && /\border\s+(?:#|id\b|[a-z]*\d)/i.test(text))) {
        return end(say("Which order do you mean? You can open it from your order history.", "Kaunsa order? Aap use order history se khol sakte hain."));
      }
      output.order = await call("track_order", { order_id: id });
      state.lastOrderId = id;
      if (/cancel/i.test(text) && output.order.cancellable) {
        state.pending = { ...expiry(), kind: "cancel", orderId: id };
        return end("Cancel this order for " + rupees(output.order.total) + "?", [{ kind: "approve", label: "Cancel order" }, { kind: "decline", label: "Keep order" }]);
      }
      if (/cancel/i.test(text)) return end(say("This order is " + output.order.status.toLowerCase().replace(/_/g, " ") + " and can no longer be cancelled.", "Yeh order abhi " + output.order.status.toLowerCase().replace(/_/g, " ") + " hai, isliye ab cancel nahi ho sakta."));
      return end(say("Your order is " + output.order.status.toLowerCase().replace(/_/g, " ") + ".", "Aapka order abhi " + output.order.status.toLowerCase().replace(/_/g, " ") + " hai."));
    }
    if (hiCommand?.kind === "view_cart" || /^(?:(?:please |can i )?(?:show|view|check|see|what(?:'s| is) in) (?:me )?)?(?:the |my )?(?:cart|basket)[?.!]?$/i.test(text)) {
      const cart = await liveCart(); return end(say(cartLine(cart), hi.cartLine(cart)));
    }
    if (/^(?:please )?(?:checkout|check out|review(?: (?:my|the))?(?: order| cart)?|preview(?: my order)?|place (?:my|the) order)[.?!]?$/i.test(text)) return await preview();

    if (compareIntent.test(text)) {
      const found = resolveIn(text, visible.map(referable), listContext());
      const picks = found.kind === "found" ? found.ids.map((id) => visible.find((item) => item.id === id)!) : [];
      if (picks.length < 2) return end(visible.length ? say("Which two options should I compare? For example, \"compare the first and third\".", "Kaunse do options compare karun? Jaise \"pehla aur teesra compare karo\".")
        : say("There's no list to compare yet. What are you looking for?", "Abhi compare karne ko koi list nahi hai. Kya dhoondh rahe hain?"));
      const lines = picks.map((item) => "Option " + (visible.indexOf(item) + 1) + ": " + item.name + " at " + item.restaurant + " — " + rupees(item.price)
        + ", spice " + item.spice + "/5, rated " + item.rating + "/5, about " + item.eta + " min.");
      const cheapest = [...picks].sort((a, b) => a.price - b.price)[0];
      const fastest = [...picks].sort((a, b) => a.eta - b.eta)[0];
      return end(lines.join("\n") + "\n" + cheapest.name + " is the cheaper pick" + (fastest !== cheapest ? ", and " + fastest.name + " arrives sooner." : " and arrives sooner too."));
    }

    if (personal && settings.memory && !exclusion.exclude.length) {
      if (/\b(?:my usual|the usual|usual order|my regular(?: order)?)\b/i.test(text)) return await remembered("usual");
      if (/\b(?:order again|reorder|re-order|same (?:as|order as) (?:last time|before)|what i (?:had|ordered|got) (?:last time|before)|my last order)\b/i.test(text)) return await remembered("again");
    }
    // A Hinglish command becomes the same structured edit as English, so the same cart checks apply.
    let command = hiCommand?.kind === "edit" ? { action: hiCommand.action, quantity: hiCommand.quantity, ref: hiCommand.ref } as ReturnType<typeof editIntent>
      : hiCommand?.kind === "add" ? { action: "add", quantity: hiCommand.quantity, ref: hiCommand.ref, verb: "select" } as ReturnType<typeof editIntent>
        : editIntent(text);
    const change = refinement(text);
    let preferenceOnly = false;
    // A reply to the open question ("pehla wala", "the second one", "Masala Dosa") answers that question
    // first, numbered in the order the question named its options. Anything else continues normally.
    let reviewAfterChoice = false;
    const explicitAdd = command?.action === "add" && /\b(?:add|daal\w*|dalo|order|mangwa\w*|mangao|put)\b/i.test(text);
    if (active?.kind === "clarify" && (!command || command.action === active.action || (command.action === "add" && !explicitAdd))) {
      const pool = active.action === "add" ? visible.map(referable)
        : (await liveCart()).items.map((line) => ({ id: line.dish_id, name: line.name, price: line.unit_price }));
      const options = active.options.flatMap((id) => pool.filter((option) => option.id === id));
      const found = resolveIn(selection?.ref ?? command?.ref ?? text, options);
      if (found.kind === "found" && found.ids.length === 1) {
        const quantity = command && command.action === active.action && command.action !== "add" ? command.quantity : active.quantity;
        reviewAfterChoice = active.reviewAfterChoice === true;
        command = { action: active.action, ref: found.ids[0], quantity } as ReturnType<typeof editIntent>;
      }
    }
    if (selection?.kind === "choice" && !command) return end(say("Which of the current options would you like?", "Current options mein se kaunsa chahiye?"));

    // Relative refinements: "something less spicy", "show cheaper ones", "options like the third one".
    // The anchor is, in order: a dish the customer names or points at; the active replacement
    // target; whatever they touched last (the displayed list, or the cart line in focus); the
    // only cart line. The first recommendation is never assumed when something closer applies.
    if (change && (!command || command.action === "replace")) {
      const cart = await liveCart();
      const inCart = (id: string | null | undefined): id is string => Boolean(id && cart.items.some((line) => line.dish_id === id));
      let anchorId: string | undefined;
      if (mentionedPositions(text).length) {
        const found = resolveIn(text, visible.map(referable), listContext());
        if (found.kind === "out_of_range") return end(say("There " + (found.size === 1 ? "is only one option" : "are only " + found.size + " options") + " in the current list. Which one do you mean?", hi.outOfRange(found.size)));
        if (found.kind === "found" && found.ids.length === 1) anchorId = found.ids[0];
      } else {
        const phrase = /\b(?:than|like|to|for|instead of)\s+(.+?)[.?!]*$/i.exec(text)?.[1]?.replace(/^(?:the|my|our) /i, "");
        if (phrase && !isPronoun(phrase) && !/^(?:it|this|that|these|those|them|ones?|options?|dishes|me|us|now|today|tonight|dinner|lunch)$/i.test(phrase)) {
          const lines = cart.items.map((line) => ({ id: line.dish_id, name: line.name, price: line.unit_price }));
          for (const pool of [lines, visible.map(referable)]) {
            const found = resolveIn(phrase, pool);
            if (found.kind === "found" && found.ids.length === 1) { anchorId = found.ids[0]; break; }
          }
        }
      }
      const anchor = anchorId ? visible.find((item) => item.id === anchorId) : undefined;
      if (inCart(anchorId) && (change.kind !== "similar" || /\b(?:replace|swap|instead)\b/i.test(text) || !anchor)) return await startReplacement(anchorId, change);
      if (anchor) return await refineAround(anchor, change);
      if (state.replace && inCart(state.replace.dishId)) return await startReplacement(state.replace.dishId, change);
      if (command?.action === "replace") {
        const target = await cartTarget(command.ref);
        if (target.id) return await startReplacement(target.id, change);
        return end(target.reason === "empty" ? say("Your cart is empty, so there's nothing to replace. What would you like?", hi.emptyCart) : whichCart(cart, "replace"));
      }
      const list = state.list && state.list.items.length && state.list.kind !== "replacements" ? state.list : null;
      const cartAnchor = inCart(state.focus) ? state.focus : cart.items.length === 1 ? cart.items[0].dish_id : undefined;
      if (list && state.topic === "list") return await refineList(list, change);
      if (cartAnchor) return await startReplacement(cartAnchor, change);
      if (cart.items.length > 1) return end(whichCart(cart, change.kind === "less_spicy" ? "find a milder alternative for" : "find an alternative for"));
      if (list) return await refineList(list, change);
      if (change.kind !== "less_spicy" && change.kind !== "spicier") return end(say("What kind of dish should I look for?", "Kis tarah ki dish dhoondhun?"));
      // Nothing on screen to compare against: a short taste-only request searches with that preference.
      // Anything longer goes to the model whole, so the rest of the request is never dropped.
      if (text.trim().split(/\s+/).length <= 5) preferenceOnly = true;
    }

    if (command) {
      if (command.quantity < 1 || command.quantity > 50) return end(say("How many servings would you like, between 1 and 50?", "Kitni plates chahiye? 1 se 50 ke beech batayiye."));
      const verb = "verb" in command ? command.verb : undefined;
      if (command.action === "replace") {
        const target = await cartTarget(command.ref);
        if (!target.id) return end(target.reason === "empty" ? say("Your cart is empty, so there's nothing to replace. What would you like?", hi.emptyCart) : whichCart(target.cart, "replace"));
        return await startReplacement(target.id);
      }
      if (command.action === "add") {
        const found = resolveIn(command.ref, visible.map(referable), listContext());
        const replacing = state.replace && state.list?.kind === "replacements";
        if (found.kind === "out_of_range") return end(say("There " + (found.size === 1 ? "is only one option" : "are only " + found.size + " options") + " in the current list. Which one would you like?", hi.outOfRange(found.size)));
        if (found.kind === "found" && replacing && verb === "select" && found.ids.length === 1) {
          return await swapTo(state.replace!.dishId, visible.find((item) => item.id === found.ids[0])!);
        }
        if (found.kind === "found") {
          if (found.ids.length > 5) return end(say("I can add up to five dishes together. Which ones should I add?", "Ek baar mein paanch dishes tak daal sakta hoon. Kaun si daalun?"));
          const picks = found.ids.map((id) => visible.find((item) => item.id === id)!);
          if (new Set(picks.map((pick) => pick.restaurant_id)).size > 1) {
            return end(joinWords(picks.map((pick) => pick.name + " (" + pick.restaurant + ")")) + " are from different restaurants, and a cart holds dishes from one restaurant. Which one would you like?");
          }
          // One atomic MCP write for every pick: all are validated against the projected basket, or nothing changes.
          const extra = picks.slice(1).map((pick) => ({ dishId: pick.id, quantity: command!.quantity }));
          const names = picks.map((pick) => quantityOf(command!.quantity, pick.name));
          const result = await runEdit("add", picks[0].id, command.quantity,
            { action: "add", dishId: picks[0].id, quantity: command.quantity, name: (picks.length > 1 ? joinWords(names) : picks[0].name).slice(0, 160), ...(extra.length && { extra }) },
            { extra });
          if (result === "switch") {
            return end(joinWords(picks.map((pick) => pick.name)) + (picks.length === 1 ? " is" : " are") + " from " + picks[0].restaurant + ", a different restaurant. Replace your current cart with " + (picks.length === 1 ? "it" : "them") + "?",
              [{ kind: "approve", label: "Replace cart" }, { kind: "decline", label: "Keep current cart" }]);
          }
          if (!("version" in result)) return result;
          if (reviewAfterChoice) return await preview();
          return end(say("I've added " + joinWords(names) + " from " + picks[0].restaurant + ". " + totalLine(result),
            hi.added(picks.map((pick) => hiQuantity(command!.quantity, pick.name)), picks[0].restaurant) + " " + hi.totalLine(result)));
        }
        if (found.kind === "ambiguous" && found.latest) {
          // Several readings of "the latest one": ask which, numbered as on screen. Nothing changes yet.
          const start = listContext().batchStart;
          const readings = found.ids.map((id) => {
            const position = visible.findIndex((item) => item.id === id) + 1;
            const [english, hindi] = position === visible.length ? ["the last one shown", "sabse aakhri dikhaya gaya"]
              : position === start ? ["the first of the new ones", "naye wale mein pehla"] : ["the one you picked last", "jo aapne aakhri baar chuna"];
            const label = "option " + position + " (" + visible[position - 1].name + ", ";
            return { en: label + english + ")", hi: label + hindi + ")" };
          });
          state.pending = { kind: "clarify", action: "add", options: found.ids.slice(0, 3), quantity: command.quantity, ...expiry() };
          const list = (words: string[], or: string) => words.length > 1 ? words.slice(0, -1).join(", ") + " " + or + " " + words.at(-1) : words.join("");
          return end(say("By \"the latest one\", do you mean " + list(readings.map((r) => r.en), "or") + "? Nothing has changed yet.",
            "\"Latest\" se aapka matlab " + list(readings.map((r) => r.hi), "ya") + " hai? Abhi kuch nahi badla."));
        }
        if (found.kind === "ambiguous") {
          const options = found.ids.map((id) => visible.find((item) => item.id === id)!).filter(Boolean);
          state.pending = { kind: "clarify", action: "add", options: options.slice(0, 3).map((option) => option.id), quantity: command.quantity, ...expiry() };
          const choices = options.slice(0, 3);
          return end(say("Which one do you mean — " + choices.map((option) => option.name + " at " + option.restaurant + " (" + rupees(option.price) + ")").join(", ").replace(/, ([^,]*)$/, " or $1") + "?",
            "Kaunsa chahiye — " + choices.map((option) => option.name + " (" + option.restaurant + ", " + rupees(option.price) + ")").join(" ya ") + "?"));
        }
        const plain = isPronoun(command.ref);
        const named = command.ref.replace(/^(?:the|a|an) /i, "");
        const positional = mentionedPositions(command.ref).length > 0 || /\b(?:last|latest|newest|both|other|cheaper|cheapest|spicier|spiciest|aakhri|akhri)\b/i.test(command.ref);
        if (positional || plain) {
          return end(visible.length ? say("I couldn't match that to the current list. Which option number would you like?", hi.unmatched)
            : say("I don't have a list of options to choose from yet. What would you like to eat?", hi.noList));
        }
        if (verb !== "select" && !/\b(?:and|or|if|unless)\b/i.test(named) && !/^D\d+$/i.test(named) && named.length <= 100) {
          // A named dish that isn't on screen: search for it by name, add only on a unique eligible match.
          const result = await call("search_restaurants", { filters: { ...reads(), query: named }, limit: 5 });
          const matches = result.matches.filter((offer) => namedMatch(offer.best.name, named));
          if (matches.length === 1) {
            const pick = itemOf(matches[0]);
            const added = await runEdit("add", pick.id, command.quantity, { action: "add", dishId: pick.id, quantity: command.quantity, name: pick.name });
            if (added === "switch") return end(pick.name + " is from " + pick.restaurant + ", a different restaurant. Replace your current cart with it?",
              [{ kind: "approve", label: "Replace cart" }, { kind: "decline", label: "Keep current cart" }]);
            if (!("version" in added)) return added;
            return end(say("I've added " + quantityOf(command.quantity, pick.name) + " from " + pick.restaurant + ". " + totalLine(added),
              hi.added([hiQuantity(command.quantity, pick.name)], pick.restaurant) + " " + hi.totalLine(added)));
          }
          if (matches.length) {
            showList("recommendations", matches, { query: named }, { next_offset: null, matching: matches.length, title: "Places serving " + named });
            state.pending = { kind: "clarify", action: "add", options: state.choices.slice(0, 3), quantity: command.quantity, ...expiry() };
            return end(say("A few restaurants serve that. Which one would you like?", "Yeh kuch restaurants mein milta hai. Kaunsa chahiye?"));
          }
          return end(say("I couldn't find " + named + " that fits " + summary() + ". Want to try a different dish?", named + " " + summary() + " mein fit hota hua nahi mila. Koi aur dish try karein?"));
        }
        if (verb === "select") command = null;
      }
    }

    if (command && command.action !== "add") {
      const target = await cartTarget(command.ref);
      const cart = target.cart;
      if (!target.id) {
        if (target.reason === "empty") return end(say("Your cart is empty. What would you like to add?", hi.emptyCart));
        const verb = command.action === "remove" ? "remove" : command.action === "swap" ? "swap" : "change";
        if (cart.items.length && command.action !== "swap" && command.action !== "double" && command.action !== "decrement") {
          state.pending = { kind: "clarify", action: command.action === "increment" ? "increment" : command.action, quantity: command.quantity,
            options: cart.items.slice(0, 3).map((line) => line.dish_id), ...expiry() };
        }
        return end(whichCart(cart, verb));
      }
      const line = cart.items.find((item) => item.dish_id === target.id)!;
      if (command.action === "swap") {
        const replacementPhrase = command.replacement!;
        const found = resolveIn(replacementPhrase, visible.map(referable), listContext());
        if (found.kind === "out_of_range") return end(say("There " + (found.size === 1 ? "is only one option" : "are only " + found.size + " options") + " in the current list. Which one should replace " + line.name + "?", hi.outOfRange(found.size)));
        if (found.kind === "found" && found.ids.length === 1) {
          const pick = visible.find((item) => item.id === found.ids[0])!;
          const lastChange = state.list?.kind === "replacements" ? state.list.request : undefined;
          const note = pick.spice > (visible.find((item) => item.id === line.dish_id)?.spice ?? pick.spice) && lastChange?.lessSpicy ? " Note that it's spicier." : "";
          return await swapTo(line.dish_id, pick, note);
        }
        if (mentionedPositions(replacementPhrase).length || /\b(?:option|last|other)\b/i.test(replacementPhrase)) {
          return end(visible.length ? "I couldn't match that to the current list. Which option number should replace " + line.name + "?"
            : "There's no list of replacement options yet. Should I show dishes from the same restaurant that could replace " + line.name + "?",
          visible.length ? undefined : [{ kind: "approve", label: "Show replacements" }]);
        }
        const wish = refinement(replacementPhrase);
        const query = replacementPhrase.replace(/\b(?:something|anything|a|an|the|less spicy|milder|lower spice|spicier|cheaper|similar|please|one|dish)\b/gi, "").trim();
        if (wish && !query) {
          // A described replacement: pick the best candidate directly, keep the rest available.
          const reply = await startReplacement(line.dish_id, wish);
          const options = state.list?.kind === "replacements" && state.replace ? state.list.items : [];
          if (!options.length || calls >= limit) return reply;
          output.actions = undefined;
          const best = options[0];
          const swapped = await swapTo(line.dish_id, best, options.length > 1 ? " There " + (options.length === 2 ? "is one more option" : "are " + (options.length - 1) + " more options") + " if you'd prefer something else." : "");
          return swapped;
        }
        if (!output.cart?.restaurant_id) return end(whichCart(cart, "swap"));
        await recordEdit(context, claim.turn, { operation: "find_replacement", source: line.dish_id, lessSpicy: false, expectedVersion: state.cartVersion });
        const menu = await call("get_menu", { restaurant_id: output.cart.restaurant_id, filters: { ...reads(), query: query || undefined }, limit: pageSize });
        if (!menu.dishes.length) {
          return end(menu.restaurant.name + " doesn't have " + (query || "a replacement") + " that fits " + summary() + ". Nothing changed — your cart still has " + quantityOf(line.quantity, line.name) + ".",
            [{ kind: "search_elsewhere", label: "Search other restaurants" }]);
        }
        state.replace = { dishId: line.dish_id, name: line.name, quantity: line.quantity, restaurantId: output.cart.restaurant_id };
        return await swapTo(line.dish_id, { id: menu.dishes[0].dish_id, name: menu.dishes[0].name, restaurant_id: output.cart.restaurant_id });
      }
      const attempt = (quantity: number): FollowUp => ({ action: "set", dishId: line.dish_id, quantity, name: line.name });
      if (command.action === "remove") {
        const result = await edit("remove", line.dish_id, 1);
        if (result === "switch") return end(say("Your cart changed.", "Aapka cart badal gaya."));
        return end(say("I've removed " + line.name + ". " + totalLine(result), hi.removed(line.name) + " " + hi.totalLine(result)));
      }
      const wanted = command.action === "double" ? line.quantity * 2 : command.action === "increment" ? line.quantity + command.quantity
        : command.action === "decrement" ? line.quantity - 1 : command.quantity;
      if (wanted < 1) {
        const result = await edit("remove", line.dish_id, 1);
        if (result === "switch") return end(say("Your cart changed.", "Aapka cart badal gaya."));
        return end(say("That was the last " + line.name + ", so I removed it. " + totalLine(result), hi.lastRemoved(line.name) + " " + hi.totalLine(result)));
      }
      if (wanted > 50) return end(say("Each dish can have up to 50 servings. You have " + countWord(line.quantity) + " now.", "Ek dish ki zyada se zyada 50 plates ho sakti hain. Abhi " + line.quantity + " hain."));
      if (wanted === line.quantity) return end(say("You already have " + quantityOf(wanted, line.name) + ". " + totalLine(cart), hi.already(wanted, line.name) + " " + hi.totalLine(cart)));
      const result = await runEdit("set", line.dish_id, wanted, attempt(wanted));
      if (result === "switch") return end(say("Your cart changed.", "Aapka cart badal gaya."));
      if (!("version" in result)) return result;
      return end(say("Done — you now have " + quantityOf(wanted, line.name) + ". " + totalLine(result), hi.set(wanted, line.name) + " " + hi.totalLine(result)));
    }

    // "Masala dosa dikhao" / "do dosa mangwa do": a named food and nothing else, like an explicit English request.
    const requestText = text.replace(/[,;]\s*(?:you (?:choose|pick|decide)|pick (?:one|the best)(?: for me)?|aap chun lo|tum chun lo)[.!]?$/i, "");
    const delegated = requestText !== text;
    const englishFood = requestedFood(requestText);
    const hiFood = hinglish && !selection && !englishFood ? hinglishFood(requestText) : null;
    const food = hiFood ? { ...hiFood, dish: hiFood.query, restaurant: undefined } : englishFood;
    const exclude = exclusion.exclude.length ? exclusion.exclude : undefined;
    if (!exclude && /^(?:please )?(?:order |find |show me )?(?:(?:something|anything)(?: nice| good| tasty)?|food)[.!?]?$/i.test(text)) {
      return end(say("What are you in the mood for — a dish, a cuisine, or something like \"spicy under ₹300\"?", "Kya khane ka mann hai — koi dish, cuisine, ya jaise \"₹300 se kam mein teekha\"?"));
    }
    const refuse = (english: string, hindi: string) => { state.hard = hardBefore; state.budgetOrigin = originBefore; return end(say(english, hindi)); };
    // An exclusion with no named food ("no dosa today, something different") is a broad request.
    // The exclusion shortcut covers only "no dosa today, something new": any other content goes to the model.
    const onlyExclusion = Boolean(exclude) && exclusion.rest.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean).length <= 4;
    const local: Proposal | null = preferenceOnly || (onlyExclusion && !food?.query) || (personal && !food?.query && mealOnly(text)) ? { action: "search", hard: {}, soft: {}, unresolved: [] }
      : food && (hiFood || hasExplicitFoodIntent(requestText, food))
        ? { action: food.order ? "add" : "search", query: food.query, quantity: food.quantity, hard: {}, soft: hot ? { spice: "hot" } : {}, unresolved: [] }
        : null;
    // Only minimized text may leave the server. If nothing meaningful remains, ask instead of sending placeholders.
    if (!local && nothingToInterpret(minimizeForModel(text))) return refuse("What would you like to eat? A dish, a cuisine or a budget is enough to start.", hi.start);
    const plan = local ?? await proposeIntent(text, signal, usage);
    if (!plan) {
      // Never execute part of a conditional request: keep the whole condition and offer manual controls.
      if (hasCondition(text)) {
        output.error = { code: "PROVIDER_UNAVAILABLE", message: "The condition could not be checked.", retryable: true };
        return refuse("I couldn't check that condition just now, so nothing changed. You can change quantities with the cart's + and − buttons, or try again in a moment.", hi.conditionUnchecked);
      }
      throw new ChatError(503, "PROVIDER_UNAVAILABLE", say("I couldn't interpret that just now. Please try again, or name a dish or cuisine.",
        "Main abhi yeh samajh nahi paya. Phir se try kijiye, ya koi dish ya cuisine ka naam batayiye."));
    }
    if (!local) {
      // Independent checks of the original words. A model proposal never overrules them.
      const mutation = ["add", "set", "remove", "swap"].includes(plan.action) || Boolean(food?.order);
      if (mutation && quantityNegation(hasCondition(text) ? actionClause(text) : text)) {
        return refuse("I'm not sure which change you want, so I haven't touched your cart. What quantity should it be?", hi.askQuantity);
      }
      const positions = mentionedPositions(text);
      if (mutation && plan.quantity && plan.quantity > 1 && positions.length) {
        return refuse("Do you mean option " + positions[0] + ", or " + plan.quantity + " servings? Nothing has changed yet.",
          "Option " + positions[0] + " chahiye, ya " + plan.quantity + " plates? Abhi kuch nahi badla.");
      }
      if (!mutation && hasCondition(text) && /\d/.test(text)
        && /\b(?:make|bump|set|change|update|raise|increase|lower|reduce|add|remove|kar do|karo|kar dijiye|daal\w*|badal\w*|hata\w*)\b/i.test(actionClause(text))) {
        // A cart change with a condition that the model did not read as a change: ask, never guess.
        return refuse("I want to get that condition exactly right, so I haven't changed your cart. Tell me the change and the limit in one short message, for example \"make it 2 if the total is under ₹500\".", hi.conditionUnclear);
      }
      if (mutation && hasCondition(text)) {
        // A naturally worded condition read by the model, used only after independent checks of the
        // customer's own words; the live cart then decides. The limit is never saved as a budget.
        const condition = checkedCondition(text, plan.hard);
        const quantity = plan.quantity ?? 1;
        // The action part usually has one deterministic reading ("make it two", "teen kar do", "one
        // more"); it wins over the model's action, which cannot see the cart. Otherwise the model's
        // action is used only when the customer's words support it.
        const clause = bareAction(actionClause(text));
        const local = hinglish ? hinglishCommand(clause) : null;
        const toNumber = /^(?:bump|bring|set|change|update|raise|increase|lower|reduce|make|take)\s+(?:it|that|this|them|(?:the|my)\s+(.+?))?\s*(?:up|down)?\s+to\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)$/i.exec(clause);
        const toCount = toNumber ? (/^\d+$/.test(toNumber[2]) ? Number(toNumber[2]) : ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].indexOf(toNumber[2].toLowerCase()) + 1) : 0;
        const known = local?.kind === "edit" && local.action !== "remove" ? { action: local.action, quantity: local.quantity, ref: local.ref }
          : local?.kind === "add" ? { action: "add", quantity: local.quantity, ref: local.ref }
            : toCount ? { action: "set", quantity: toCount, ref: toNumber![1] ?? "" } : editIntent(clause);
        const parsedEdit = known && ["set", "increment", "double", "decrement", "add"].includes(known.action) ? { action: known.action, quantity: known.quantity, ref: known.ref } : null;
        const edit = !condition || food?.order ? null
          : parsedEdit && (parsedEdit.action !== "add" || mentionedPositions(parsedEdit.ref).length) ? parsedEdit
            : plan.action === "set" && plan.quantity && mentionsCount(text, plan.quantity) && !incrementCue(clause) ? { action: "set", quantity: plan.quantity, ref: plan.query ?? "" }
              : plan.action === "add" && (quantity === 1 || mentionsCount(text, quantity))
                ? positions.length === 1 ? { action: "add", quantity, ref: text } : incrementCue(clause) ? { action: "increment", quantity, ref: plan.query ?? "" }
                  // "Bump it to two": a quantity-setting verb with a stated number sets that quantity.
                  : quantity > 1 && /\b(?:make|bump|set|change|update|raise|lower|increase|decrease|kar do|kar dijiye|karo|badal\w*)\b/i.test(clause) ? { action: "set", quantity, ref: plan.query ?? "" } : null
                : null;
        if (condition && edit) {
          state.hard = hardBefore;
          state.budgetOrigin = originBefore;
          return await conditionalEdit(edit, condition);
        }
        return refuse("I want to get that condition exactly right, so I haven't changed your cart. Tell me the change and the limit in one short message, for example \"make it 2 if the total is under ₹500\".", hi.conditionUnclear);
      }
      const proposed = foodTerms(plan.query);
      if (proposed && contradictsNegation(text, proposed)) return refuse("Okay, not " + proposed + ". What would you like instead?", hi.insteadOf(proposed));
    }
    const needsClarification = plan.unresolved.length > 0 || plan.action === "clarify";
    // A request that names a food is searched even if the model wanted to clarify; the results are the question.
    // If the model named none, try the message's own food words; an empty search falls back to asking.
    // A broad request with preferences ("something light, not too spicy") is a search, even when the
    // model marks the dish itself unresolved; only a request with nothing to search on is asked about.
    const lightWords = /\b(?:light|not heavy|halka|halki|halke)\b(?! (?:teekha|tikha|spicy|mirch))/i.test(text);
    if (lightWords && plan.soft.light === undefined) plan.soft = { ...plan.soft, light: true };
    const searchable = Object.keys(plan.soft).length > 0 || Object.keys(plan.hard).length > 0 || Boolean(namedMeal(text))
      || /\b(?:not too spicy|mild|kam teekha|halka teekha|(?:zyada|jyada|bahut) teekha (?:nahi|mat|na))\b/i.test(text);
    // Food words guessed from the whole sentence are tried only when nothing else is searchable.
    const guessed = needsClarification && !food?.query && !foodTerms(plan.query) && !searchable ? foodWordsFromText(text) : undefined;
    if (needsClarification && !food?.query && !foodTerms(plan.query) && !guessed && !hot && !Object.keys(parsed.hard).length && !exclude && !searchable) {
      return end(say("What would you like to eat? A dish, a cuisine or a budget is enough to start.", hi.start));
    }
    // The customer's own words set the limits. A model copy of the same limit is dropped; a real
    // disagreement is asked about (P09-R1: "under 350" parsed as ₹349 versus a proposed 350).
    const limits = reconcileLimits(parsed.hard, plan.hard, parsed.priceWords);
    if ("conflict" in limits) {
      const key = limits.conflict;
      return end(say("Which " + (key === "max_eta" ? "delivery time in minutes" : key.includes("spice") ? "spice level" : "price limit") + " should I use?",
        "Kaunsi " + (key === "max_eta" ? "delivery time (minutes mein)" : key.includes("spice") ? "spice level" : "price limit") + " rakhun?"));
    }
    plan.hard = limits.proposal;
    if ((plan.hard.diet && parsed.hard.diet && plan.hard.diet !== parsed.hard.diet)
      || (plan.target_id && !state.choices.includes(plan.target_id) && plan.target_id !== state.focus)) return end(say("Which dish and restrictions should I use?", "Kaunsi dish aur kaunsi restrictions rakhun?"));
    if (food?.quantity && plan.quantity !== undefined && plan.quantity !== food.quantity) return end(say("How many servings would you like?", "Kitni plates chahiye?"));
    if (hot && plan.hard.min_spice === 4) delete plan.hard.min_spice;
    state.hard = mergeRestrictions(state.hard, plan.hard);
    // Soft taste preferences are temporary: a new request replaces the previous one.
    const softSpice = hot || change?.kind === "spicier" ? "hot" as const
      : /\b(?:mild|not too spicy|kam teekha|kam tikha|halka teekha|(?:zyada|jyada|bahut) teekha (?:nahi|mat|na))\b/i.test(text) || change?.kind === "less_spicy" ? "mild" as const : plan.soft.spice;
    // A meal the customer names is sent as prefer.meal; it is never derived from the clock.
    const meal = namedMeal(text);
    state.soft = { ...plan.soft, ...(softSpice && { spice: softSpice }), ...(meal && { meal }) };
    if (!softSpice) delete state.soft.spice;
    if (plan.action === "set" && /\b(?:bump|bring|adjust|raise|lower|cut|set|change|make)\b.*\b(?:to|at)\b/i.test(text)) {
      const wanted = requestedQuantity(text);
      if (!wanted || wanted !== plan.quantity) return end(say("How many servings should the selected dish have?", "Chuni hui dish ki kitni plates rakhun?"));
      const cart = await liveCart();
      const target = cart.items.filter(line => text.toLowerCase().includes(line.name.toLowerCase()) || text.toUpperCase().includes(line.dish_id));
      const id = target.length === 1 ? target[0].dish_id
        : !target.length && /\b(?:it|that|those|this)\b/i.test(text) ? state.focus : null;
      if (!id || !cart.items.some(line => line.dish_id === id) || (plan.target_id && plan.target_id !== id)) return end(whichCart(cart, "change"));
      const line = cart.items.find((item) => item.dish_id === id)!;
      const result = await runEdit("set", id, wanted, { action: "set", dishId: id, quantity: wanted, name: line.name });
      if (result === "switch") return end(say("Your cart changed.", "Aapka cart badal gaya."));
      if (!("version" in result)) return result;
      return end(say("Done — you now have " + quantityOf(wanted, line.name) + ". " + totalLine(result), hi.set(wanted, line.name) + " " + hi.totalLine(result)));
    }
    if (plan.action === "view") { const cart = await liveCart(); return end(cartLine(cart)); }
    if (!["search", "add", "clarify", "menu"].includes(plan.action)) return end(say("Would you like to find a dish or change your cart?", "Koi dish dhoondhni hai ya cart badalna hai?"));
    // Model queries can carry adjectives ("paneer comforting dish"); search on the food words only.
    const query = foodTerms(food ? food.query : plan.query) ?? guessed ?? categoryQuery(text);
    const dishWords = food?.dish ? foodTerms(food.dish) : undefined;
    const prefer = preferenceFor(state.soft);
    const filters: Filters = { ...reads(), query };
    // Dish-level discovery across the catalogue unless the customer asks for restaurants.
    const group = /\b(?:restaurants?|places?|eater(?:y|ies)|outlets?|joints?)\b/i.test(text) ? "restaurant" as const : "dish" as const;
    // Personalized dish lists are saved as one ranked batch of up to 25 and revealed 10, 10, then 5.
    const batched = personal && group === "dish";
    const result = await call("search_restaurants", { filters, prefer, limit: batched ? batchSize : pageSize, group });
    // P09-R8: a named cuisine ("seafood", "street food", "desserts") also matches the restaurant cuisine.
    const named = result.matches.filter(o => (!food?.restaurant || normalizedName(o.restaurant.name) === normalizedName(food.restaurant))
      && (!dishWords || namedMatch(o.best.name, dishWords) || namedMatch(o.restaurant.cuisine, dishWords)));
    const scoped = named.filter((offer) => !excluded(offer, exclude));
    // Restaurant results: prefer dishes named after the food. Dish results already put name matches first.
    const byName = query && !food?.restaurant && group === "restaurant" ? scoped.filter((o) => namedMatch(o.best.name, query)) : [];
    const eligible = byName.length ? byName : scoped;
    if (!eligible.length && guessed) {
      if (calls < limit) await liveCart();
      return end(say("What would you like to eat? A dish, a cuisine or a budget is enough to start.", hi.start));
    }
    if (!eligible.length) {
      // Find the limiting flexible constraint (never diet or allergens) with one extra read.
      const relaxable = (["max_total", "max_eta", "max_price"] as const).filter((key) => state.hard[key] !== undefined);
      if (relaxable.length && calls + 1 < limit) {
        const loose: Filters = { ...reads(), query };
        for (const key of relaxable) delete loose[key];
        const wider = await call("search_restaurants", { filters: loose, prefer, limit: 3 });
        const near = wider.matches.filter(o => !dishWords || namedMatch(o.best.name, dishWords) || namedMatch(o.restaurant.cuisine, dishWords));
        if (near.length) {
          const cheapest = [...near].sort((a, b) => a.best.price - b.best.price)[0];
          const fastest = [...near].sort((a, b) => a.best.eta - b.best.eta)[0];
          const blockers: string[] = [];
          if (state.hard.max_total !== undefined && cheapest.best.price > state.hard.max_total) blockers.push("the cheapest is " + rupees(cheapest.best.price) + ", over your " + rupees(state.hard.max_total) + " limit");
          if (state.hard.max_price !== undefined && cheapest.best.price > state.hard.max_price) blockers.push("the cheapest is " + rupees(cheapest.best.price) + " a dish");
          if (state.hard.max_eta !== undefined && fastest.best.eta > state.hard.max_eta) blockers.push("the fastest takes about " + fastest.best.eta + " min");
          await liveCart().catch(() => undefined);
          return end(say("Nothing" + (query ? " matching " + query : "") + " fits all of " + summary() + (blockers.length ? ": " + joinWords(blockers) : "")
            + ". Would you like to raise the limit, or try something else?",
          (query ? query + " mein " : "") + "kuch bhi " + summary() + " mein poori tarah fit nahi hota" + (blockers.length ? " (" + joinWords(blockers) + ")" : "") + ". Limit badhayein, ya kuch aur try karein?"));
        }
      }
      if (calls < limit) await liveCart();
      const restrictions = summary();
      return end(query ? say("I couldn't find " + query + (restrictions ? " that fits " + restrictions : "") + ". What else would you like to try?", query + " " + summary() + " mein fit hota hua nahi mila. Aur kya try karein?")
        : say("Nothing fits " + summary() + " right now. Which preference would you like to change?", "Abhi " + summary() + " mein kuch fit nahi hota. Kaunsi preference badlein?"));
    }
    const shownOffers = batched ? eligible.slice(0, pageSize) : eligible;
    const nextOffset = named.length === result.matches.length ? result.next_offset : null;
    const matchingCount = exclude ? undefined : scoped.length === result.matches.length ? result.matching : eligible.length;
    const request: ActiveList["request"] = { query, prefer, group, ...(exclude && { exclude }) };
    const title = query ? "Options for " + query : prefer?.meal ? prefer.meal[0].toUpperCase() + prefer.meal.slice(1) + " ideas" : "Recommendations";
    if (batched) showBatch(eligible, request, { next_offset: nextOffset, matching: matchingCount, title });
    else showList("recommendations", shownOffers, request, { next_offset: nextOffset, matching: matchingCount, title });
    // P09-R4: "chicken biryani for two" keeps the servings for whichever option is chosen next,
    // including when the model asked for clarification instead of a plain search.
    const servings = servingsHint(text);
    const keepServings = () => { if (servings) state.pending = { kind: "clarify", action: "add", options: state.choices, quantity: servings, ...expiry() }; };
    const alternative = !food?.restaurant && unmatchedDishQuery(query, shownOffers.map(offer => offer.best.name));
    if (needsClarification && !alternative) {
      keepServings();
      return end(say("Here are some " + (query ? query + " " : "") + "options that fit " + (summary() || "your profile") + ". " + (servings ? "Which one should I add for " + countWord(servings) : "Which would you like") + ", or what should I change?",
        "Yeh rahe kuch " + (query ? query + " " : "") + "options jo " + (summary() || "aapki profile") + " mein fit hote hain. " + (servings ? servings + " plates ke liye kaunsa daalun" : "Kaunsa chahiye") + ", ya kya badlun?"));
    }
    if (!alternative && food?.order && (plan.action === "add" || plan.action === "search")) {
      if (!food.query && !Object.keys(state.hard).length && !Object.keys(state.soft).length) return end(say("Which dish or cuisine would you like?", "Kaunsi dish ya cuisine chahiye?"));
      if (!delegated && food.dish && (eligible.length > 1 || result.next_offset !== null)) {
        state.pending = { kind: "clarify", action: "add", options: state.choices, quantity: food.quantity, reviewAfterChoice: true, ...expiry() };
        // Name the dish only when the request named food ("one light jain lunch" is not a dish).
        const label = dishWords ? quantityOf(food.quantity, food.dish) : food.quantity > 1 ? countWord(food.quantity) : "";
        return end(say("Which option should I add" + (label ? " for " + label : "") + "?",
          (label ? (dishWords ? food.quantity + " " + food.dish : String(food.quantity)) + " ke liye kaunsa" : "Kaunsa") + " option daalun?"));
      }
      const pick = itemOf(eligible[0]);
      const added = await runEdit("add", pick.id, food.quantity, { action: "add", dishId: pick.id, quantity: food.quantity, name: pick.name });
      if (added === "switch") return end(pick.name + " is from " + pick.restaurant + ", a different restaurant. Replace your current cart with it?",
        [{ kind: "approve", label: "Replace cart" }, { kind: "decline", label: "Keep current cart" }]);
      if (!("version" in added)) return added;
      return await preview();
    }
    if (calls < limit) await liveCart();
    const exact = shownOffers.filter((offer) => !unmetPreferences(offer, prefer).length).length;
    const taste = spiceWords(prefer);
    const scope = summary();
    const shown = shownOffers.length;
    const total = matchingCount ?? shown;
    const noun = group === "restaurant" ? "restaurant" : "option";
    const count = total > shown ? "the top " + shown + " of " + total : pluralize(shown, noun);
    keepServings();
    const ask = servings ? say(" Which one should I add for " + countWord(servings) + "?", " " + servings + " plates ke liye kaunsa daalun?") : "";
    // P09-R5: results that only share a restaurant name or cuisine are never presented as the named dish.
    if (alternative) {
      return end(say("I couldn't find " + query + (scope ? " that fits " + scope : "") + ". Here are the closest matches instead.",
        query + (scope ? " " + scope + " mein" : "") + " nahi mila. Yeh sabse kareeb wale options hain.") + ask);
    }
    if (prefer && taste && !exact) {
      const best = shownOffers[0].best.spice_level;
      return end(say("Nothing " + taste + " fits " + (scope || "your restrictions") + ", so here are the closest matches instead — the " + (shownOffers.filter((offer) => offer.best.spice_level === best).length > 1 ? "first few are" : "first is") + " spice " + best + "/5.",
        "Koi " + taste + " option " + (scope || "aapki restrictions") + " mein fit nahi hua, isliye yeh sabse kareeb wale hain — " + (shownOffers.filter((offer) => offer.best.spice_level === best).length > 1 ? "pehle kuch" : "pehla") + " spice " + best + "/5 hai.") + ask);
    }
    if (prefer && taste && exact < shown) {
      return end(say("I found " + pluralize(exact, taste + " option") + " that " + (exact === 1 ? "fits " : "fit ") + (scope || "your restrictions") + ", shown first. After that, the options are the closest " + (prefer.min_spice !== undefined ? "milder" : "spicier") + " ones.",
        exact + " " + taste + " option" + (exact === 1 ? "" : "s") + " " + (scope || "aapki restrictions") + " mein fit hue, woh pehle dikhaye hain. Uske baad sabse kareeb " + (prefer.min_spice !== undefined ? "kam teekhe" : "zyada teekhe") + " options hain.") + ask);
    }
    const without = exclude ? ", leaving out " + joinWords(exclude) : "";
    return end(say("Here " + (shown === 1 && total === 1 ? "is one " + noun : "are " + count) + (taste ? " " + taste + " options" : "")
      + (query ? (group === "restaurant" ? " serving " : " for ") + query : prefer?.meal ? " for " + prefer.meal : "") + (scope ? " that fit " + scope : "") + without + ".",
    hi.options(total > shown ? "top " + shown + " (kul " + total + " mein se)" : shown + " " + noun + (shown === 1 ? "" : "s"), query ?? prefer?.meal, scope,
      exclude ? ", " + joinWords(exclude) + " ke bina" : "")) + ask);
  } catch (error) {
    if (error instanceof UncertainEdit) throw error;
    if (controlStarted && !(error instanceof CommerceError) && !(error instanceof ChatError)) throw new UncertainEdit(usage);
    if (error instanceof CommerceError && error.code === "CLARIFICATION_REQUIRED" && state.caution) {
      // A write or review touched a dish that declares the unresolved allergen: ask before anything changes.
      state.pending = { kind: "restriction", question: state.caution.question, ...expiry() };
    }
    const known = error instanceof ChatError || error instanceof CommerceError;
    const code = known ? error.code : signal.aborted ? "TURN_INTERRUPTED" : "MCP_UNAVAILABLE";
    const message = known ? customerMessage(error, output.cart) : "The request was interrupted. Check your cart before continuing.";
    output.error = { code, message, retryable: error instanceof CommerceError ? error.retryable : code === "PROVIDER_UNAVAILABLE" };
    return end(message);
  } finally {
    await client?.close();
  }
}

// Safety and restriction text keeps its exact English wording; a Hinglish thread also gets this
// plain explanation of the same facts (P07.7). Checkout and approval text is never rewritten.
const safetyHints: [RegExp, string][] = [
  [/You mentioned a nut allergy, so I'm leaving out/, "Matlab: aapne nut allergy batayi hai, isliye jab tak aap nahi batate, aisi dishes nahi dikha raha."],
  [/I won't filter for nuts/, "Matlab: nuts ka filter nahi lagega; aapki diet aur saved allergies lagu rahengi."],
  [/I've set that question aside/, "Matlab: sawaal abhi chhod diya, par nut wali dishes tab tak nahi dikhaunga jab tak aap nahi batate."],
  [/dropped that question and haven't added a restriction/, "Matlab: koi nayi restriction add nahi hui."],
  [/I'll leave out dishes with .* in this conversation/, "Matlab: is chat mein yeh cheezein wali dishes nahi dikhengi; saved profile nahi badla."],
  [/I'll keep those restrictions for this conversation/, "Matlab: yeh restrictions is chat mein lagu rahengi."],
  [/lists an allergen you avoid/, "Matlab: is dish mein aapka allergen hai, isliye add nahi kiya; cart nahi badla."],
  [/doesn't fit your diet/, "Matlab: yeh dish aapki diet mein fit nahi hoti, isliye add nahi ki; cart nahi badla."],
  [/would arrive later than your delivery limit/, "Matlab: yeh aapki delivery time limit se der se aayegi; cart nahi badla."],
  [/changed in another window, so I stopped/, "Matlab: cart doosri window mein badla, isliye overwrite se bachne ke liye ruka. Cart check karke phir try kijiye."],
  [/(?:limit|budget).*Nothing in your cart changed/i, "Matlab: yeh aapki limit se zyada hai; cart nahi badla."],
];
function safetyHint(text: string) {
  return safetyHints.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** Customer-facing explanation: what blocked the action, what is unchanged, what to do next. */
function customerMessage(error: ChatError | CommerceError, cart: Cart | null): string {
  const unchanged = " Nothing in your cart changed.";
  switch (error.code) {
    case "STALE_CART": case "STALE_CONVERSATION": return "Your cart changed in another window, so I stopped to avoid overwriting it. Check the cart and try again.";
    case "ALLERGEN_CONFLICT": return "That dish lists an allergen you avoid, so I can't add it." + unchanged;
    case "DIET_CONFLICT": return "That dish doesn't fit your diet, so I can't add it." + unchanged;
    case "ETA_EXCEEDED": return "That dish would arrive later than your delivery limit." + unchanged;
    case "CLOSED": return "That restaurant is closed right now." + unchanged;
    case "LINE_MISSING": return "That dish is no longer in your cart. " + (cart ? "Check the cart for the current items." : "");
    case "QUANTITY_LIMIT": return "Each dish can have between 1 and 50 servings." + unchanged;
    case "BUDGET_EXCEEDED": return error.message + unchanged;
    case "FILTER_CONFLICT": return error.message.replace(/\.$/, "") + "." + unchanged;
    case "CLARIFICATION_REQUIRED": return error.message;
    case "NOT_FOUND": return "I couldn't find that dish or restaurant." + unchanged;
    case "CALL_LIMIT": case "PROVIDER_UNAVAILABLE": case "UNAUTHENTICATED": return error.message;
    default: return error.message;
  }
}

export type { Dish, Restaurant };
