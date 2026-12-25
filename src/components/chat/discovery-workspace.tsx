"use client";

import { sessionFetch } from "../../lib/session-fetch";
import { ArrowUp, Plus, ShoppingBasket, Square } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { BrowserCartAction } from "../../contracts/cart";
import type { ChatAction, ChatInput, ConversationDetail, PublicTurn } from "../../contracts/chat";
import type { Cart, Dish, Offer, Restaurant } from "../../contracts/discovery";
import type { Allergen, City, Diet } from "../../contracts/identity";
import { readChatStream } from "../../lib/chat-stream";
import { SignOut } from "../account/sign-out";
import { ReviewCard } from "../checkout/review-card";
import { LiveReceipt } from "../orders/live-receipt";
import type { Order } from "../../contracts/checkout";
import { Button } from "../ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { ListenButton, stopPlayback } from "./listen-button";
import { MenuDrawer } from "./menu-drawer";
import { VoiceInput } from "./voice-input";
import { OfferCarousel, type OfferActions } from "./offer-carousel";

type Thread = { id: string; title: string };
type Profile = { city: City; diet: Diet; allergens: Allergen[]; budget: number | null };
type Selection = NonNullable<ChatInput["selection"]>;
const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const quickPrompts = ["Show vegetarian dosas", "Find something spicy under ₹300", "Show Jain options"];
const dietNames: Record<Diet, string> = { jain: "Jain", veg: "Vegetarian", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };
const allergenNames: Record<Allergen, string> = { peanut: "peanuts", tree_nut: "tree nuts", dairy: "dairy", egg: "egg", gluten: "gluten", soy: "soy", shellfish: "shellfish" };

async function readDetail(id: string) {
  const response = await sessionFetch(`/api/conversations/${id}`, { cache: "no-store" });
  if (!response.ok) return null;
  return await response.json() as ConversationDetail;
}

async function createThread(reuseEmpty = false) {
  const response = await sessionFetch("/api/conversations", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(reuseEmpty ? { reuse_empty: true } : {}),
  });
  if (!response.ok) throw new Error("Could not start a conversation.");
  return await response.json() as { id: string; revision: number };
}

function Message({ turn, latest, listActive, swapping, actions, onAction, listenIn }: {
  turn: PublicTurn; latest: boolean; listActive: boolean; swapping: boolean; actions: OfferActions; onAction: (action: ChatAction) => void;
  /** With voice on: the conversation whose completed replies offer Listen. */
  listenIn?: string | null;
}) {
  const offers = turn.result?.offers ?? [];
  const suggested = latest && turn.status !== "running" ? turn.result?.actions ?? [] : [];
  return (
    <article className="min-w-0 space-y-3">
      {/* Welcome suggestions open the chat without a typed message. */}
      {turn.user_text && !turn.result?.list?.welcome
        && <p className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-2xl bg-secondary px-4 py-3 select-text">{turn.user_text}</p>}
      {/* Replies are copied with ordinary text selection; there is no per-message copy control. */}
      {turn.assistant_text && <p className="min-w-0 whitespace-pre-wrap break-words select-text">{turn.assistant_text}</p>}
      {listenIn && turn.assistant_text && turn.status === "complete" && <ListenButton conversationId={listenIn} turnId={turn.id} />}
      {!turn.assistant_text && turn.result?.error && <p className="text-destructive select-text">{turn.result.error.message}</p>}
      {suggested.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="Suggested next steps">
          {suggested.map((action) => action.kind === "profile"
            ? <Link key={action.kind} href="/profile" className="inline-flex h-10 items-center rounded-lg border border-border px-3 text-sm font-semibold text-primary">{action.label}</Link>
            : <Button key={action.kind} className="h-10" variant={action.kind === "approve" ? "default" : "outline"} disabled={actions.disabled} onClick={() => onAction(action)}>{action.label}</Button>)}
        </div>
      )}
      {turn.tool_summary.length > 0 && (
        <details className="rounded-lg border border-border bg-card px-3 py-2 text-sm text-muted-foreground" open={turn.status === "running" || undefined}>
          <summary className="cursor-pointer font-semibold">Tool activity</summary>
          <ul className="mt-2 space-y-1">
            {turn.tool_summary.map((trace, index) => (
              <li key={index} className="flex flex-wrap items-center gap-x-3">
                <code className="break-all text-xs text-foreground">{trace.name}</code>
                <span>{trace.phase === "start" ? "Started" : `${trace.code ?? "Finished"} · ${trace.elapsed_ms ?? 0} ms`}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {offers.length > 0 && <OfferCarousel offers={offers} list={turn.result?.list} reasons={turn.result?.reasons} latest={listActive} actions={actions}
        swapping={swapping && turn.result?.list?.kind === "replacements"} />}
    </article>
  );
}

function ConstraintChips({ profile, detail }: { profile: Profile; detail: ConversationDetail | null }) {
  const hard = detail?.state.hard ?? {};
  const chips: { label: string; origin: string }[] = [];
  const order: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];
  if (profile.diet !== "nonveg") chips.push({ label: dietNames[profile.diet], origin: "profile" });
  if (hard.diet && order.indexOf(hard.diet) < order.indexOf(profile.diet)) chips.push({ label: dietNames[hard.diet], origin: "this chat" });
  for (const allergen of profile.allergens) chips.push({ label: "No " + allergenNames[allergen], origin: "profile" });
  for (const allergen of hard.avoid ?? []) if (!profile.allergens.includes(allergen)) chips.push({ label: "No " + allergenNames[allergen], origin: "this chat" });
  if (profile.budget !== null) chips.push({ label: "Budget " + rupees.format(profile.budget), origin: "profile" });
  if (hard.max_total !== undefined) chips.push({ label: "Up to " + rupees.format(hard.max_total), origin: detail?.state.budgetOrigin === "revision" ? "raised in chat" : "this chat" });
  if (hard.max_price !== undefined) chips.push({ label: "Up to " + rupees.format(hard.max_price) + " a dish", origin: "this chat" });
  if (hard.max_eta !== undefined) chips.push({ label: "Within " + hard.max_eta + " min", origin: "this chat" });
  if (detail?.state.soft.spice) chips.push({ label: detail.state.soft.spice === "hot" ? "Prefers spicy" : "Prefers mild", origin: "preference" });
  // An allergy mentioned but not yet confirmed: shown so the customer can see it is being handled.
  const caution = detail?.state.caution;
  if (caution) chips.push({ label: "Leaving out " + caution.avoid.map((allergen) => allergenNames[allergen]).join(" and "), origin: "allergy to confirm" });
  if (!chips.length) return null;
  return (
    <ul aria-label="Active restrictions and preferences" className="mt-3 flex flex-wrap gap-2">
      {chips.map((chip) => (
        <li key={chip.label + chip.origin} className="rounded-full border border-border bg-background px-3 py-1 text-xs">
          <span className="font-semibold">{chip.label}</span> <span className="text-muted-foreground">· {chip.origin}</span>
        </li>
      ))}
    </ul>
  );
}

function CartSummary({ cart, disabled, stale, edit, notice, profileBudget, replacing }: {
  cart: Cart | null; disabled: boolean; stale: boolean; notice: string; profileBudget: number | null; replacing: string | null;
  edit: (dishId: string, name: string, action: "set" | "remove" | "swap", quantity?: number) => void;
}) {
  const fromProfile = cart?.limit_inr !== null && cart?.limit_inr !== undefined && profileBudget !== null && profileBudget <= cart.limit_inr;
  return (
    <aside className="rounded-2xl border border-border bg-card p-4 lg:sticky lg:top-6 lg:self-start">
      <h2 className="flex items-center gap-2 font-bold"><ShoppingBasket aria-hidden="true" className="size-5 text-primary" /> Cart</h2>
      {cart === null ? <p className="mt-3 text-sm text-muted-foreground">Loading your cart…</p> : (
        <>
          {!cart.items.length && <p className="mt-3 text-sm text-muted-foreground">Your cart is empty.</p>}
          {cart.items.length > 0 && <ul className="mt-3 space-y-2 text-sm">{cart.items.map((item) => (
            <li key={item.dish_id} className={"space-y-2 rounded-lg border p-2 " + (replacing === item.dish_id ? "border-primary" : "border-border")}>
              <div className="flex justify-between gap-2"><span>{item.quantity} × {item.name}</span><span>{rupees.format(item.subtotal)}</span></div>
              {replacing === item.dish_id && <p className="text-xs font-semibold text-primary">Choosing a replacement…</p>}
              <div className="flex flex-wrap gap-1">
                <Button className="min-h-11 min-w-11" variant="outline" aria-label={`Decrease ${item.name} quantity`} disabled={disabled || item.quantity <= 1} onClick={() => edit(item.dish_id, item.name, "set", item.quantity - 1)}>−</Button>
                <Button className="min-h-11 min-w-11" variant="outline" aria-label={`Increase ${item.name} quantity`} disabled={disabled || item.quantity >= 50} onClick={() => edit(item.dish_id, item.name, "set", item.quantity + 1)}>+</Button>
                <Button className="min-h-11" variant="ghost" disabled={disabled} onClick={() => edit(item.dish_id, item.name, "swap")}>Swap</Button>
                <Button className="min-h-11" variant="ghost" disabled={disabled} onClick={() => edit(item.dish_id, item.name, "remove")}>Remove</Button>
              </div>
            </li>
          ))}</ul>}
          <p className="mt-4 flex justify-between gap-2 border-t border-border pt-3"><span>Total</span><strong>{rupees.format(cart.total)}</strong></p>
          {cart.limit_inr !== null && (
            <p className="mt-2 text-sm text-muted-foreground">
              Budget {rupees.format(cart.limit_inr)} · {fromProfile ? "from your profile" : "set in this chat"}
              {cart.total <= cart.limit_inr ? ` · ${rupees.format(cart.limit_inr - cart.total)} left` : ` · ${rupees.format(cart.total - cart.limit_inr)} over`}
            </p>
          )}
          {cart.eta !== null && <p className="mt-2 text-sm text-muted-foreground">{cart.eta} min estimated delivery</p>}
          {cart.blocked.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-destructive">{cart.blocked.map((reason, index) => <li key={index}>{reason}</li>)}</ul>}
        </>
      )}
      <p role="status" className="mt-2 text-sm text-muted-foreground">{notice || (stale ? "Cart figures may be out of date." : "")}</p>
    </aside>
  );
}

const welcomeText = "Suggestions for you";

export function DiscoveryWorkspace({ profile, initial, threads, welcome = false, liveTracking = false, voice = false }: {
  profile: Profile; initial: ConversationDetail | null; threads: Thread[]; welcome?: boolean; liveTracking?: boolean; voice?: boolean;
}) {
  const router = useRouter();
  const [detail, setDetail] = useState(initial);
  const [recentThreads, setRecentThreads] = useState(threads);
  const [roomId, setRoomId] = useState(initial?.id ?? null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<PublicTurn | null>(null);
  const [liveCart, setLiveCart] = useState<Cart | null>(() => initial?.turns.findLast((turn) => turn.result?.cart)?.result?.cart ?? null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [cartNotice, setCartNotice] = useState("");
  const [cartBusy, setCartBusy] = useState(false);
  const [staleCart, setStaleCart] = useState(true);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<{ dish: { dish_id: string; name: string }; restaurant: string; version: number } | null>(null);
  const [reviewId, setReviewId] = useState(initial?.state.reviewId ?? null);
  const displayedStage = useRef<{ id: string; stage: number } | null>(null);
  const rememberStage = useCallback((stage: { id: string; stage: number } | null) => { displayedStage.current = stage; }, []);
  const [receiptIds, setReceiptIds] = useState<string[]>(() => initial?.receipt_ids ?? (initial?.state.lastOrderId ? [initial.state.lastOrderId] : []));
  const rememberOrder = useCallback((id: string | null) => {
    if (id) setReceiptIds(ids => ids.includes(id) ? ids : [...ids, id].slice(-20));
  }, []);
  const [placedOrder, setPlacedOrder] = useState<Order | null>(null);
  // P07.9: the signed reference of a voice draft in the composer. It stays with the text through
  // edits and retries, and is dropped when the composer is cleared or the message is accepted.
  const [voiceDraft, setVoiceDraft] = useState<string | null>(null);
  const composer = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => stopPlayback, []);
  const cartLock = useRef(false);
  const active = useRef<AbortController | null>(null);
  const retry = useRef<{ roomId: string; revision: number; clientId: string; text: string } | null>(null);
  const running = detail?.turns.some((turn) => turn.status === "running") ?? false;
  const replacing = detail?.state.replace ?? null;

  useEffect(() => () => active.current?.abort(), []);
  const acceptCart = useCallback((cart: Cart) => {
    setLiveCart((previous) => !previous || cart.version >= previous.version ? cart : previous);
    setStaleCart(false);
  }, []);
  const refreshCart = useCallback(async (conversationId: string | null = roomId) => {
    try {
      const response = await sessionFetch("/api/cart/action", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: conversationId ?? undefined, client_id: crypto.randomUUID(), action: "view", args: {} }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json() as { data: Cart };
      acceptCart(result.data);
    } catch {
      setStaleCart(true);
    }
  }, [acceptCart, roomId]);
  useEffect(() => {
    const refresh = () => { if (!cartLock.current) void refreshCart(); };
    const initialRefresh = window.setTimeout(refresh, 0);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.clearTimeout(initialRefresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [refreshCart]);
  useEffect(() => {
    if (!running || !roomId || busy) return;
    const timer = window.setTimeout(() => {
      void readDetail(roomId).then((loaded) => {
        if (!loaded) return;
        setDetail(loaded);
        if (loaded.turns.every(turn => turn.status !== "running")) {
          setReviewId(loaded.state.reviewId);
          rememberOrder(loaded.state.lastOrderId);
          void refreshCart(roomId);
        }
      }).catch(() => {});
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [busy, detail, refreshCart, rememberOrder, roomId, running]);

  // Open an empty chat with welcome suggestions once; typed messages are never sent for the owner.
  const welcomed = useRef(false);
  const [welcoming, setWelcoming] = useState(false);
  // A message submitted while welcome suggestions load is kept and sent right after them.
  const [queued, setQueued] = useState<{ text: string; voice: string | null } | null>(null);
  useEffect(() => {
    if (!welcome || welcomed.current || detail?.turns.length) return;
    const timer = window.setTimeout(() => {
      if (welcomed.current || active.current) return;
      welcomed.current = true;
      setWelcoming(true);
      void send(undefined, { text: welcomeText, selection: { kind: "welcome", ref: "start" } }).finally(() => setWelcoming(false));
    }, 0);
    return () => window.clearTimeout(timer);
  });
  useEffect(() => {
    if (!queued || welcoming || busy || running || active.current) return;
    const timer = window.setTimeout(() => {
      setQueued(null);
      void send(undefined, { ...queued, restore: true });
    }, 0);
    return () => window.clearTimeout(timer);
  });

  async function ensureRoom() {
    if (roomId) return roomId;
    const room = await createThread(true);
    setRoomId(room.id);
    if (window.location.pathname === "/genie") window.history.replaceState(null, "", `/genie/${room.id}`);
    return room.id;
  }

  function acceptVoiceDraft(text: string, reference: string, uncertain: boolean) {
    // Added to whatever is in the composer, never over it; nothing is sent until Send.
    const kept = Boolean(composer.current?.value.trim());
    setDraft((current) => current.trim() ? current.trimEnd() + " " + text : text);
    setVoiceDraft(reference);
    setNotice(uncertain ? "I wasn't sure I heard that right. Check the text before sending."
      : kept ? "Added what you said after your text. Check it, then press Send." : "Check the text, then press Send.");
    composer.current?.focus();
  }

  async function newChat() {
    try {
      const room = await createThread();
      router.push(`/genie/${room.id}`);
    } catch {
      setNotice("Could not start a conversation. Try again.");
    }
  }

  async function send(event?: FormEvent<HTMLFormElement>, override?: { text: string; selection?: Selection; restore?: boolean; voice?: string | null }) {
    event?.preventDefault();
    if (!override && welcoming) {
      const typed = draft.trim();
      if (typed && typed.length <= 2_000) { setQueued({ text: typed, voice: voiceDraft }); setDraft(""); setVoiceDraft(null); }
      return;
    }
    const text = override ? override.text : draft.trim();
    if (!text || busy || running || cartLock.current || text.length > 2_000 || active.current) return;

    const abort = new AbortController();
    active.current = abort;
    setNotice("");
    setBusy(true);
    let id = roomId;
    let accepted = false;
    let done = false;

    try {
      const welcomeTurn = override?.selection?.kind === "welcome";
      if (!id) {
        const room = await createThread(welcomeTurn);
        id = room.id;
        setRoomId(id);
      }
      // The automatic welcome never rewrites the address: a navigation the customer starts while
      // it loads must win. The thread URL is set on the customer's own first message instead.
      if (!welcomeTurn && window.location.pathname === "/genie") window.history.replaceState(null, "", `/genie/${id}`);
      const revision = detail?.revision ?? 0;
      const existing = retry.current;
      const clientId = existing && existing.roomId === id && existing.text === text && existing.revision === revision
        ? existing.clientId : crypto.randomUUID();
      retry.current = { roomId: id, revision, clientId, text };
      setPending({ id: clientId, user_text: override?.selection?.kind === "welcome" ? "" : text, assistant_text: null, status: "running", result: null, tool_summary: [] });

      const stage = displayedStage.current;
      let decision: { review_id: string; stage_nonce: string } | undefined;
      const spoken = override ? override.voice ?? null : voiceDraft;
      // A voice draft never carries a typed approval: only the review's buttons approve it.
      if (!override && !spoken && !detail?.state.pending && stage && stage.id === reviewId && /^(?:yes|no|approve|decline|confirm)[.!]?$/i.test(text)) {
        const challenge = await sessionFetch(`/api/reviews/${stage.id}/challenge`, {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: abort.signal,
          body: JSON.stringify({ stage: stage.stage }),
        });
        if (!challenge.ok) { setNotice("The review changed. Open the current review again."); return; }
        decision = { review_id: stage.id, stage_nonce: (await challenge.json()).stage_nonce };
      }
      const response = await sessionFetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: abort.signal,
        body: JSON.stringify({ conversation_id: id, client_id: clientId, revision, text, ...decision, ...(spoken && { voice_draft: spoken }),
          ...(override?.selection && { selection: override.selection }),
        }),
      });
      if (!response.ok) {
        const result = await response.json();
        // An automatic welcome that is no longer wanted (the thread already started) is dropped quietly.
        if (welcomeTurn) { setPending(null); return; }
        // Keep the signed marker on rejection. A retry must never become a typed approval.
        setNotice(result.error?.message ?? "Could not send that message.");
        setPending(null);
        if (override?.restore) { setDraft(text); setVoiceDraft(spoken); }
        return;
      }

      await readChatStream(response, (event) => {
        switch (event.name) {
          case "accepted":
            accepted = true;
            if (!override) { setDraft(""); setVoiceDraft(null); }
            setPending((turn) => turn && { ...turn, id: event.data.turn_id });
            break;
          case "tool":
            setPending((turn) => turn && { ...turn, tool_summary: [...turn.tool_summary, event.data] });
            break;
          case "text":
            setPending((turn) => turn && { ...turn, assistant_text: (turn.assistant_text ?? "") + event.data.delta });
            break;
          case "choices":
            setPending((turn) => turn && { ...turn, result: { offers: event.data.offers, list: event.data.list, actions: event.data.actions, reasons: event.data.reasons, cart: null, error: null } });
            break;
          case "cart":
            acceptCart(event.data.cart);
            break;
          case "review":
            setReviewId(event.data.review_id);
            break;
          case "order":
            rememberOrder(event.data.order.order_id);
            setPlacedOrder(event.data.order);
            break;
          case "error":
            if (event.data.code === "STALE_CONVERSATION") setNotice("The conversation changed. Review the latest messages.");
            break;
          case "done":
            done = true;
            setPending((turn) => turn && { ...turn, status: "complete" });
            break;
        }
      });
    } catch {
      setNotice(abort.signal.aborted ? "Stopped. Checking the conversation." : "Connection interrupted. Checking the conversation.");
    } finally {
      try {
        if (id) {
          const loaded = await readDetail(id);
          if (loaded) {
            setDetail(loaded);
            setReviewId(loaded.state.reviewId);
            if (loaded.receipt_ids) setReceiptIds(loaded.receipt_ids);
            else rememberOrder(loaded.state.lastOrderId);
            const cart = loaded.turns.findLast((turn) => turn.result?.cart)?.result?.cart;
            if (cart) setLiveCart((previous) => !previous || previous.version <= cart.version ? cart : previous);
            if (!done || loaded.turns.at(-1)?.result?.error || !cart || cart.version !== loaded.state.cartVersion
              || JSON.stringify(detail?.state.hard) !== JSON.stringify(loaded.state.hard)) {
              await refreshCart(id);
            }
            setPending(null);
          }
        }
        if (done) {
          retry.current = null;
          void sessionFetch("/api/conversations", { cache: "no-store" }).then(async (response) => {
            if (response.ok) setRecentThreads((await response.json() as { conversations: Thread[] }).conversations);
          }).catch(() => {});
        }
        if (!accepted) setPending(null);
      } catch {
        setNotice("Could not reload the conversation. Refresh this page to try again.");
      } finally {
        active.current = null;
        setBusy(false);
      }
    }
  }

  type Action = Exclude<BrowserCartAction, { action: "view" }>;
  type Command = { [Key in Action["action"]]: Pick<Extract<Action, { action: Key }>, "action" | "args"> }[Action["action"]];
  async function changeCart(command: Command, label?: { name: string; restaurant: string }) {
    if (cartLock.current || busy || running || staleCart) return;
    cartLock.current = true;
    setCartBusy(true);
    setCartNotice("");
    try {
      let conversationId = roomId;
      if (!conversationId) {
        const room = await createThread();
        conversationId = room.id;
        setRoomId(room.id);
        window.history.replaceState(null, "", `/genie/${room.id}`);
      }
      const response = await sessionFetch("/api/cart/action", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, conversation_id: conversationId, client_id: crypto.randomUUID() }),
      });
      const result = await response.json() as { data?: Cart | { review_id: string }; error?: { code: string; message: string } };
      if (!response.ok || !result.data) {
        if (result.error?.code === "RESTAURANT_SWITCH" && label && command.action === "add" && !command.args.replace_cart) {
          setReplacement({ dish: { dish_id: command.args.dish_id, name: label.name }, restaurant: label.restaurant, version: command.args.expected_version });
        } else {
          setCartNotice((result.error?.message ?? "Could not update your cart.") + " Your cart is unchanged.");
        }
        if (response.status === 409 || response.status >= 500) await refreshCart();
        return;
      }
      if ("review_id" in result.data) {
        setReviewId(result.data.review_id);
        return;
      }
      acceptCart(result.data);
      const line = command.action !== "preview" ? result.data.items.find((item) => item.dish_id === (command.action === "swap" ? command.args.replacement_id : command.args.dish_id)) : undefined;
      setCartNotice(command.action === "add" && line ? `Added ${label?.name ?? line.name}. Total ${rupees.format(result.data.total)}.`
        : command.action === "swap" && line ? `Swapped in ${line.name}, keeping ${line.quantity}. Total ${rupees.format(result.data.total)}.`
          : command.action === "remove" ? `Removed. Total ${rupees.format(result.data.total)}.` : `Updated. Total ${rupees.format(result.data.total)}.`);
      setReviewId(null);
      if (conversationId) {
        const loaded = await readDetail(conversationId);
        if (loaded) { setDetail(loaded); setReviewId(loaded.state.reviewId); }
      }
    } catch {
      setCartNotice("The connection dropped. Checking your cart.");
      await refreshCart();
    } finally {
      setCartBusy(false);
      cartLock.current = false;
    }
  }

  function add(offer: Offer) {
    if (!liveCart) return;
    const question = detail?.state.pending;
    if (question?.kind === "clarify" && question.action === "add" && question.options.includes(offer.best.dish_id)) {
      void send(undefined, { text: "Add " + offer.best.name, selection: { kind: "choice", ref: offer.best.dish_id } });
      return;
    }
    void changeCart({ action: "add", args: { dish_id: offer.best.dish_id, expected_version: liveCart.version } }, { name: offer.best.name, restaurant: offer.restaurant.name });
  }
  function swapTo(dishId: string) {
    if (!liveCart || !replacing) return;
    void changeCart({ action: "swap", args: { dish_id: replacing.dishId, replacement_id: dishId, expected_version: liveCart.version } });
  }

  function edit(dishId: string, name: string, action: "set" | "remove" | "swap", quantity?: number) {
    if (!liveCart) return;
    const args = { dish_id: dishId, expected_version: liveCart.version };
    if (action === "swap") {
      // Replacement mode is a conversation step: the server remembers the target and lists same-restaurant options.
      void send(undefined, { text: `Find a replacement for ${name}`, selection: { kind: "replace", ref: dishId } });
    } else if (action === "set" && quantity !== undefined) {
      void changeCart({ action, args: { ...args, quantity } });
    } else if (action === "remove") {
      void changeCart({ action, args });
    }
  }

  function runAction(action: ChatAction) {
    void send(undefined, { text: action.label, selection: { kind: "action", ref: action.kind } });
  }

  const cartDisabled = staleCart || busy || running || cartBusy;
  const offerActions: OfferActions = {
    add, swap: (offer) => swapTo(offer.best.dish_id),
    menu: (offer) => void send(undefined, { text: `View menu at ${offer.restaurant.name}`, selection: { kind: "menu", ref: offer.best.dish_id } }),
    browse: (restaurantId) => setMenuFor(restaurantId),
    more: () => void send(undefined, { text: "Show more options", selection: { kind: "more", ref: "list" } }),
    disabled: cartDisabled,
  };
  // The streamed turn is replaced by its saved copy once the conversation reloads.
  const turns = [...(detail?.turns ?? []), ...(pending && !detail?.turns.some((turn) => turn.id === pending.id) ? [pending] : [])];
  const latestListTurn = turns.findLast((turn) => turn.result?.offers.length)?.id;

  return (
    <div className="mx-auto grid min-h-dvh max-w-[1500px] gap-4 px-4 py-4 select-none lg:grid-cols-[190px_minmax(0,1fr)_280px] lg:gap-6 lg:px-6 lg:py-6">
      <aside className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 lg:sticky lg:top-6 lg:self-start">
        <Link href="/genie" className="w-fit text-lg font-bold">Twiggy <span className="text-primary">Genie</span></Link>
        <Button className="h-11 self-start" variant="outline" disabled={busy} onClick={newChat}><Plus aria-hidden="true" /> New chat</Button>
        {recentThreads.length > 0 && <nav aria-label="Conversations" className="space-y-1">
          {recentThreads.map((thread) => (
            <Link key={thread.id} aria-current={thread.id === roomId ? "page" : undefined} href={`/genie/${thread.id}`} className="block rounded-lg px-2 py-2 text-sm hover:bg-muted aria-[current=page]:bg-secondary">
              {thread.title}
            </Link>
          ))}
        </nav>}
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/profile" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Profile</Link>
          <Link href="/orders" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Orders</Link>
          <SignOut />
        </div>
      </aside>
      <main className="flex min-w-0 flex-col rounded-2xl border border-border bg-card p-4 sm:p-6 lg:min-h-[calc(100dvh-3rem)]">
        <header className="mb-6 border-b border-border pb-4">
          <h1 className="text-2xl font-bold">Genie</h1>
          <p className="mt-1 text-sm text-muted-foreground">{profile.city}</p>
          <ConstraintChips profile={profile} detail={detail} />
        </header>
        <div className="min-w-0 flex-1 space-y-6" aria-live="polite" aria-busy={busy}>
          {turns.map((turn) => (
            <Message key={turn.id} turn={turn} latest={turn.id === turns.at(-1)?.id} listActive={turn.id === latestListTurn} actions={offerActions} onAction={runAction}
              listenIn={voice && turn.id !== pending?.id ? roomId : null}
              swapping={Boolean(replacing) && turn.id === latestListTurn && turn.result?.list?.replacing?.dish_id === replacing?.dishId} />
          ))}
          {reviewId && <ReviewCard key={reviewId + ":" + detail?.revision} id={reviewId} onStage={rememberStage} onClose={() => setReviewId(null)}
            onPlaced={(id) => { rememberOrder(id); void refreshCart(); }} />}
          {!detail?.turns.length && !pending && (
            <section className="space-y-4">
              <h2 className="text-xl font-semibold">What would you like to eat?</h2>
              <div className="flex flex-wrap gap-2">
                {quickPrompts.map((prompt) => <Button key={prompt} className="h-11" variant="outline" onClick={() => setDraft(prompt)}>{prompt}</Button>)}
              </div>
            </section>
          )}
        </div>
        {receiptIds.map(id => <div key={id} className="mt-6"><LiveReceipt id={id} placed={placedOrder} live={liveTracking} /></div>)}
        {replacing && (
          <div role="status" className="mt-6 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary bg-secondary p-3 text-sm">
            <span>Replacing <strong>{replacing.quantity} × {replacing.name}</strong>. Pick a replacement above, or keep it.</span>
            <Button variant="outline" className="h-10" disabled={busy || running}
              onClick={() => runAction({ kind: "cancel_replace", label: `Keep ${replacing.name}`.slice(0, 80) })}>Keep {replacing.name}</Button>
          </div>
        )}
        <form className="mt-6 rounded-2xl border border-input p-3" onSubmit={send}>
          <label htmlFor="genie-message" className="sr-only">Message Genie</label>
          <textarea id="genie-message" ref={composer} aria-describedby="discovery-privacy" value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!event.repeat) event.currentTarget.form?.requestSubmit();
              }
            }}
            maxLength={2_000} rows={2} placeholder="Tell Genie what you're looking for" className="w-full resize-y rounded-lg bg-card p-2 select-text placeholder:text-muted-foreground" />
          <div className="flex items-center justify-between gap-3">
            <p role="status" className="text-sm text-muted-foreground">
              {notice || (queued ? "Sending your message after the suggestions load…" : busy || running ? "Working on it…" : "")}
            </p>
            <div className="flex items-center gap-2">
              {voiceDraft && !busy && <Button type="button" variant="ghost" onClick={() => {
                  setDraft(""); setVoiceDraft(null); setNotice(""); composer.current?.focus();
                }}>Clear voice draft</Button>}
                {voice && <VoiceInput disabled={busy || running} ensureRoom={ensureRoom} onNotice={setNotice}
                onStart={() => { stopPlayback(); displayedStage.current = null; }} onDraft={acceptVoiceDraft} />}
              {busy && !welcoming ? <Button className="h-11" variant="outline" type="button" onClick={() => active.current?.abort()}><Square aria-hidden="true" /> Stop</Button>
                : <Button className="h-11" type="submit" disabled={!draft.trim() || running || Boolean(queued)}><ArrowUp aria-hidden="true" /> Send</Button>}
            </div>
          </div>
          <p id="discovery-privacy" className="mt-2 text-xs text-muted-foreground">Chat text may be sent to Google Gemini, or Groq as a backup, to understand your request. Recognized personal details are removed first.</p>
          {voice && <p id="voice-privacy" className="mt-1 text-xs text-muted-foreground">Voice recordings are sent to Sarvam to turn them into text. You can edit the text before sending; a voice message never approves an order.</p>}
        </form>
      </main>
      <div className="space-y-2">
        <CartSummary cart={liveCart} disabled={cartDisabled} stale={staleCart} edit={edit} notice={cartNotice}
          profileBudget={profile.budget} replacing={replacing?.dishId ?? null} />
        <Button className="min-h-11 w-full" disabled={cartDisabled || !liveCart?.items.length || Boolean(liveCart.blocked.length)}
          onClick={() => { if (liveCart) void changeCart({ action: "preview", args: { expected_version: liveCart.version } }); }}>
          Review order
        </Button>
        {staleCart && <Button variant="outline" onClick={() => void refreshCart()}>Refresh cart</Button>}
      </div>
      <MenuDrawer restaurantId={menuFor} conversationId={roomId} swapping={replacing && liveCart?.restaurant_id === menuFor ? replacing.dishId : null}
        disabled={cartDisabled} onClose={() => setMenuFor(null)}
        onAdd={(dish: Dish, restaurant: Restaurant) => add({ best: dish, restaurant })} onSwap={(dish) => swapTo(dish.dish_id)} />
      <AlertDialog open={replacement !== null} onOpenChange={(open) => { if (!open) setReplacement(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace your current cart?</AlertDialogTitle>
            <AlertDialogDescription>Your current dishes will be removed and replaced with {replacement?.dish.name} from {replacement?.restaurant}.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep existing cart</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (replacement) void changeCart({ action: "add", args: { dish_id: replacement.dish.dish_id,
                expected_version: replacement.version, replace_cart: true } });
            }}>Replace cart</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
