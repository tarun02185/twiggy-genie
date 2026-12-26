"use client";

import { sessionFetch } from "../../lib/session-fetch";
import { ArrowDown, ArrowUp, Flame, HandPlatter, Leaf, Menu, Mic, ShoppingBag, Soup, Square, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition, type FocusEvent, type FormEvent, type ReactNode } from "react";
import { cn } from "cn";
import type { BrowserCartAction } from "../../contracts/cart";
import type { ChatAction, ChatInput, ConversationDetail, PublicTurn } from "../../contracts/chat";
import type { Cart, Dish, Offer, Restaurant } from "../../contracts/discovery";
import { readChatStream } from "../../lib/chat-stream";
import { rupees } from "../../lib/format";
import { large, medium, useMediaQuery, wide } from "../../lib/use-media-query";
import { Wordmark } from "../brand/brand";
import { ReviewCard } from "../checkout/review-card";
import { LiveReceipt } from "../orders/live-receipt";
import type { Order } from "../../contracts/checkout";
import { Button } from "../ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../ui/sheet";
import { CartPanel } from "./cart-panel";
import { ConstraintChips, type WorkspaceProfile } from "./constraint-chips";
import { stopPlayback } from "./listen-button";
import { MenuDrawer } from "./menu-drawer";
import { Message } from "./message";
import { VoiceInput } from "./voice-input";
import { type OfferActions } from "./offer-carousel";
import { WorkspaceNav, type Thread } from "./workspace-nav";

type Selection = NonNullable<ChatInput["selection"]>;
type Meal = "breakfast" | "lunch" | "snack" | "dinner";

async function readDetail(id: string, cursor?: string) {
  const response = await sessionFetch(`/api/conversations/${id}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, { cache: "no-store" });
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

const welcomeText = "Suggestions for you";
const scrollKey = (id: string) => `genie:scroll:${id}`;

/** Editable examples under the welcome composer. Choosing one fills the composer; nothing is sent. */
function suggestions(profile: WorkspaceProfile, memory: boolean) {
  const list: { label: string; text: string; icon: typeof Flame }[] = [
    { label: "Spicy under ₹300", text: "Find something spicy under ₹300", icon: Flame },
    { label: "Something light", text: "Show me something light", icon: Leaf },
  ];
  if (memory) list.push({ label: "My usual", text: "Order my usual", icon: HandPlatter });
  else if (profile.diet === "jain") list.push({ label: "Jain options", text: "Show Jain options", icon: Soup });
  else list.push({ label: "Vegetarian dosas", text: "Show vegetarian dosas", icon: Soup });
  return list;
}

function greetingFor(name: string, meal: Meal | null) {
  const first = Array.from(name.trim().split(/\s+/)[0]).slice(0, 24).join("");
  const ask = meal === "breakfast" ? "What’s for breakfast" : meal === "lunch" ? "What’s for lunch" : meal === "dinner" ? "What’s for dinner"
    : meal === "snack" ? "Snack time" : "What would you like to eat";
  return first ? `${ask}, ${first}?` : `${ask}?`;
}

function ChiliDecor() {
  return (
    <svg viewBox="0 0 64 48" aria-hidden="true" focusable="false" className="ml-2 inline-block h-[0.85em] w-auto align-baseline">
      <path d="M10 40c14 4 34-2 44-20 2-4 6-6 7-3 1 4-4 14-14 20-12 8-28 9-37 6-3-1-2-4 0-3z" fill="#e0301c" />
      <path d="M54 19c1-5 3-8 6-10" stroke="#3f7a2e" strokeWidth="3" fill="none" strokeLinecap="round" />
      <path d="M46 6l4 7M54 3l1 7M40 10l5 6" stroke="#ff4925" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function DiscoveryWorkspace({ profile, initial, threads, threadsCursor = null, welcome = false, liveTracking = false, voice = false, memory = false, name = "", meal = null }: {
  profile: WorkspaceProfile; initial: ConversationDetail | null; threads: Thread[]; threadsCursor?: string | null;
  welcome?: boolean; liveTracking?: boolean; voice?: boolean; memory?: boolean; name?: string; meal?: Meal | null;
}) {
  const router = useRouter();
  const [starting, startChat] = useTransition();
  const [detail, setDetail] = useState(initial);
  // Turns older than the latest saved page: loaded with Load earlier messages, or kept when a reload shifts the page.
  const [older, setOlder] = useState<{ turns: PublicTurn[]; exhausted: boolean }>({ turns: [], exhausted: !initial?.next_cursor });
  const detailRef = useRef(initial);
  const olderRef = useRef(older);
  const [recentThreads, setRecentThreads] = useState(threads);
  const [threadCursor, setThreadCursor] = useState(threadsCursor);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [roomId, setRoomId] = useState(initial?.id ?? null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<PublicTurn | null>(null);
  const [liveCart, setLiveCart] = useState<Cart | null>(() => initial?.turns.findLast((turn) => turn.result?.cart)?.result?.cart ?? null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [cartNotice, setCartNotice] = useState("");
  const [cartBusy, setCartBusy] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const cartRead = useRef<AbortController | null>(null);
  const [staleCart, setStaleCart] = useState(true);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const [replacement, setReplacement] = useState<{ dish: { dish_id: string; name: string }; restaurant: string; version: number } | null>(null);
  const [reviewId, setReviewId] = useState(initial?.state.reviewId ?? null);
  const [focusReview, setFocusReview] = useState(false);
  const reviewAfterSheet = useRef(false);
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
  const thread = useRef<HTMLDivElement | null>(null);
  const follow = useRef(true);
  const retry = useRef<{ roomId: string; revision: number; clientId: string; text: string } | null>(null);
  const running = detail?.turns.some((turn) => turn.status === "running") ?? false;
  const replacing = detail?.state.replace ?? null;

  // Layout state. The cart panel appears beside chat for a populated cart or when opened explicitly.
  const isWide = useMediaQuery(wide, true);
  const isLarge = useMediaQuery(large, true);
  const isMedium = useMediaQuery(medium, true);
  const [navOpen, setNavOpen] = useState(false);
  const [cartSheet, setCartSheet] = useState(false);
  const [cartPanel, setCartPanel] = useState(() => Boolean(initial?.turns.findLast((turn) => turn.result?.cart)?.result?.cart?.items.length));
  const compactTrigger = useRef<HTMLButtonElement | null>(null);
  const navTrigger = useRef<HTMLButtonElement | null>(null);
  const wideTrigger = useRef<HTMLButtonElement | null>(null);
  // Focus returns to whichever cart button is visible at this width.
  const focusCartTrigger = () => [compactTrigger.current, wideTrigger.current].find((node) => node?.offsetParent)?.focus();
  // Close overlays that no longer apply once the viewport grows past their breakpoint.
  const [seenWidth, setSeenWidth] = useState({ isWide, isLarge });
  if (seenWidth.isWide !== isWide || seenWidth.isLarge !== isLarge) {
    setSeenWidth({ isWide, isLarge });
    if (isWide) setNavOpen(false);
    if (isLarge) setCartSheet(false);
  }

  const applyDetail = useCallback((loaded: ConversationDetail) => {
    // Keep turns that a newer page no longer includes, so the visible history never jumps.
    const shown = [...olderRef.current.turns, ...(detailRef.current?.turns ?? [])];
    const first = loaded.turns[0]?.id;
    const index = first ? shown.findIndex((turn) => turn.id === first) : -1;
    if (index < 0 && shown.length) {
      // The entire latest page changed elsewhere. Don't splice two non-contiguous pages.
      const next = { turns: [], exhausted: !loaded.next_cursor };
      olderRef.current = next;
      setOlder(next);
    } else if (index > 0 && detailRef.current?.id === loaded.id) {
      const next = { ...olderRef.current, turns: shown.slice(0, index) };
      olderRef.current = next;
      setOlder(next);
    }
    detailRef.current = loaded;
    setDetail(loaded);
  }, []);

  useEffect(() => () => {
    active.current?.abort();
    cartRead.current?.abort();
  }, []);
  const cartVersion = useRef(liveCart?.version);
  const acceptCart = useCallback((cart: Cart) => {
    if (cartVersion.current !== undefined && cart.version < cartVersion.current) return;
    if (cart.version !== cartVersion.current) setCartNotice("");
    cartVersion.current = cart.version;
    setLiveCart(cart);
    setStaleCart(false);
    if (cart.items.length) setCartPanel(true);
  }, []);
  const refreshCart = useCallback(async (conversationId: string | null = roomId, reconcile = false) => {
    cartRead.current?.abort();
    const read = new AbortController();
    cartRead.current = read;
    try {
      const response = await sessionFetch("/api/cart/action", {
        signal: read.signal,
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: conversationId ?? undefined, client_id: crypto.randomUUID(), action: "view", args: {} }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json() as { data: Cart };
      if (read.signal.aborted) return;
      // A change in another tab can retire a review, choice or replacement.
      if (reconcile && conversationId && result.data.version !== detailRef.current?.state.cartVersion) {
        const loaded = await readDetail(conversationId);
        if (read.signal.aborted) return;
        if (!loaded || loaded.state.cartVersion !== result.data.version) throw new Error();
        applyDetail(loaded);
        setReviewId(loaded.state.reviewId);
        rememberOrder(loaded.state.lastOrderId);
      }
      acceptCart(result.data);
    } catch {
      if (!read.signal.aborted) setStaleCart(true);
    }
  }, [acceptCart, applyDetail, rememberOrder, roomId]);
  useEffect(() => {
    const refresh = () => { if (!cartLock.current && !active.current) void refreshCart(roomId, true); };
    // An automatic welcome already reads the basket and reconciles on completion.
    const initialRefresh = welcome && !initial?.turns.length ? undefined : window.setTimeout(refresh, 0);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.clearTimeout(initialRefresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [initial, refreshCart, roomId, welcome]);
  useEffect(() => {
    if (!running || !roomId || busy) return;
    const timer = window.setTimeout(() => {
      void readDetail(roomId).then((loaded) => {
        if (!loaded) return;
        applyDetail(loaded);
        if (loaded.turns.every(turn => turn.status !== "running")) {
          setReviewId(loaded.state.reviewId);
          rememberOrder(loaded.state.lastOrderId);
          void refreshCart(roomId);
        }
      }).catch(() => {});
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [applyDetail, busy, detail, refreshCart, rememberOrder, roomId, running]);

  // Open an empty chat with welcome suggestions once; typed messages are never sent for the owner.
  const welcomed = useRef(false);
  const [welcoming, setWelcoming] = useState(false);
  // A message submitted while welcome suggestions load is kept and sent right after them.
  const [queued, setQueued] = useState<{ text: string; voice: string | null } | null>(null);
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

  function newChat() {
    if (starting) return;
    startChat(async () => {
      try {
        const room = await createThread();
        setNavOpen(false);
        router.push(`/genie/${room.id}`);
      } catch {
        setNotice("Could not start a conversation. Try again.");
      }
    });
  }

  async function moreThreads() {
    if (!threadCursor || loadingThreads) return;
    setLoadingThreads(true);
    try {
      const response = await sessionFetch(`/api/conversations?cursor=${encodeURIComponent(threadCursor)}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const page = await response.json() as { conversations: Thread[]; next_cursor: string | null };
      setRecentThreads((current) => [...current, ...page.conversations.filter((thread) => !current.some((known) => known.id === thread.id))]);
      setThreadCursor(page.next_cursor);
    } catch {
      setNotice("Could not load more chats. Try again.");
    } finally {
      setLoadingThreads(false);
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
    if (!text || busy || running || deciding || cartLock.current || text.length > 2_000 || active.current) return;

    cartRead.current?.abort();
    setCartNotice("");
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
      if (!welcomeTurn) follow.current = true;
      setPending({ id: clientId, user_text: override?.selection?.kind === "welcome" ? "" : text, assistant_text: null, status: "running", result: null, tool_summary: [] });

      const stage = displayedStage.current;
      let decision: { review_id: string; stage_nonce: string } | undefined;
      const spoken = override ? override.voice ?? null : voiceDraft;
      // A voice draft never carries a typed approval: only the review's buttons approve it.
      if (!override && !spoken && !staleCart && !detail?.state.pending && stage && stage.id === reviewId && /^(?:yes|no|approve|decline|confirm)[.!]?$/i.test(text)) {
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
            // The customer may already be composing the next turn while the POST is in flight.
            if (!override && composer.current?.value === draft) { setDraft(""); setVoiceDraft(null); }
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
          if (!loaded) throw new Error();
          applyDetail(loaded);
          setReviewId(loaded.state.reviewId);
          if (loaded.receipt_ids) setReceiptIds(loaded.receipt_ids);
          else rememberOrder(loaded.state.lastOrderId);
          const latest = loaded.turns.at(-1)?.result;
          if (!done || latest?.error || cartVersion.current !== loaded.state.cartVersion
            || (detail && JSON.stringify(detail.state.hard) !== JSON.stringify(loaded.state.hard))
            || (staleCart && !latest?.cart)) {
            await refreshCart(id);
          }
          setPending(null);
        } else await refreshCart(null);
        if (done) {
          retry.current = null;
          void sessionFetch("/api/conversations", { cache: "no-store" }).then(async (response) => {
            if (!response.ok) return;
            const page = (await response.json() as { conversations: Thread[] }).conversations;
            // Refresh the first page and keep any older chats loaded with More chats.
            setRecentThreads((current) => [...page, ...current.filter((thread) => !page.some((fresh) => fresh.id === thread.id))]);
          }).catch(() => {});
        }
        if (!accepted) setPending(null);
      } catch {
        setNotice("Could not reload the conversation. Refresh this page to try again.");
        setPending(null);
        await refreshCart(id, true);
      } finally {
        active.current = null;
        setBusy(false);
      }
    }
  }

  type Action = Exclude<BrowserCartAction, { action: "view" }>;
  type Command = { [Key in Action["action"]]: Pick<Extract<Action, { action: Key }>, "action" | "args"> }[Action["action"]];
  async function changeCart(command: Command, label?: { name: string; restaurant: string }) {
    if (cartLock.current || busy || running || deciding || staleCart) return;
    cartLock.current = true;
    cartRead.current?.abort();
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
          setCartNotice(result.error?.message ?? "Could not verify your cart update.");
        }
        if (response.status === 409 || response.status >= 500) await refreshCart(conversationId, true);
        return;
      }
      if ("review_id" in result.data) {
        // The review opens in the conversation: close the cart sheet and move focus to its heading.
        // Wait for the closing sheet to release its focus trap, even on a fast review GET.
        if (cartSheet && !isLarge) {
          reviewAfterSheet.current = true;
          setCartSheet(false);
        } else setFocusReview(true);
        follow.current = true;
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
        if (loaded) { applyDetail(loaded); setReviewId(loaded.state.reviewId); }
      }
    } catch {
      setCartNotice("The connection dropped. Check your cart before trying again.");
      await refreshCart(roomId, true);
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
      setCartSheet(false);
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

  async function loadEarlier() {
    if (!roomId || loadingEarlier) return;
    const first = [...older.turns, ...(detail?.turns ?? [])][0];
    if (!first) return;
    setLoadingEarlier(true);
    try {
      const page = await readDetail(roomId, first.id);
      if (!page) throw new Error();
      const node = thread.current;
      anchor.current = node ? { height: node.scrollHeight, top: node.scrollTop } : null;
      const next = { turns: [...page.turns.filter((turn) => !olderRef.current.turns.some((known) => known.id === turn.id)), ...olderRef.current.turns], exhausted: page.next_cursor === null };
      olderRef.current = next;
      setOlder(next);
    } catch {
      setNotice("Could not load earlier messages. Try again.");
    } finally {
      setLoadingEarlier(false);
    }
  }

  const cartDisabled = staleCart || busy || running || cartBusy || deciding;
  const offerActions: OfferActions = {
    add, swap: (offer) => swapTo(offer.best.dish_id),
    menu: (offer) => void send(undefined, { text: `View menu at ${offer.restaurant.name}`, selection: { kind: "menu", ref: offer.best.dish_id } }),
    browse: (restaurantId, trigger) => {
      menuTrigger.current = trigger;
      setCartNotice("");
      setMenuFor(restaurantId);
    },
    more: () => void send(undefined, { text: "Show more options", selection: { kind: "more", ref: "list" } }),
    disabled: cartDisabled,
  };
  // The streamed turn is replaced by its saved copy once the conversation reloads.
  const saved = [...older.turns, ...(detail?.turns ?? [])];
  const turns = [...saved, ...(pending && !saved.some((turn) => turn.id === pending.id) ? [pending] : [])];
  const latestListTurn = turns.findLast((turn) => turn.result?.offers.length)?.id;
  const hasEarlier = older.turns.length ? !older.exhausted : Boolean(detail?.next_cursor);
  // Welcome is the opening state: until the customer's own first message the composer leads.
  const opening = !turns.some((turn) => turn.user_text && !turn.result?.list?.welcome);

  // Scrolling: remember the position per thread, follow new content only while at the end,
  // keep the visible anchor when older messages are prepended, and offer Jump to latest.
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [jump, setJump] = useState(false);
  const atEnd = (node: HTMLElement) => node.scrollHeight - node.scrollTop - node.clientHeight < 96;
  const contentSignal = `${turns.length}:${turns.at(-1)?.assistant_text?.length ?? 0}:${turns.at(-1)?.tool_summary.length ?? 0}:${turns.at(-1)?.status}:${reviewId}:${receiptIds.length}`;
  const restored = useRef(false);
  useLayoutEffect(() => {
    const node = thread.current;
    if (!node || opening) return;
    if (anchor.current) {
      node.scrollTop = anchor.current.top + (node.scrollHeight - anchor.current.height);
      anchor.current = null;
      return;
    }
    if (!restored.current) {
      restored.current = true;
      let stored = null;
      try { if (roomId) stored = window.sessionStorage.getItem(scrollKey(roomId)); } catch { /* Storage is optional. */ }
      node.scrollTop = stored !== null ? Number(stored) : node.scrollHeight;
      follow.current = atEnd(node);
      return;
    }
    if (follow.current) {
      node.scrollTop = node.scrollHeight;
      setJump(false);
    } else {
      setJump(true);
    }
  }, [contentSignal, older.turns.length, opening, roomId]);
  function onThreadScroll() {
    const node = thread.current;
    if (!node) return;
    follow.current = atEnd(node);
    if (follow.current) setJump(false);
    try {
      if (roomId) window.sessionStorage.setItem(scrollKey(roomId), String(Math.round(node.scrollTop)));
    } catch { /* Private browsing can disable storage. */ }
  }
  function jumpToLatest() {
    const node = thread.current;
    if (!node) return;
    follow.current = true;
    node.scrollTo({ top: node.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    setJump(false);
  }

  // The composer is one mounted instance. Moving it from the welcome position to the bottom
  // keeps its draft, voice state and focus.
  // Moving the node can drop focus to the body; only then is it put back in the message field.
  const composerHadFocus = useRef(false);
  function onComposerFocus() { composerHadFocus.current = true; }
  function onComposerBlur(event: FocusEvent<HTMLFormElement>) {
    const next = event.relatedTarget;
    composerHadFocus.current = next === null || event.currentTarget.contains(next as Node);
  }
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (composerHadFocus.current && (!focused || focused === document.body)) composer.current?.focus({ preventScroll: true });
  }, [opening]);

  const populated = Boolean(liveCart?.items.length);
  const reviewDisabled = cartDisabled || !liveCart?.items.length || Boolean(liveCart?.blocked.length);
  const openCart = () => {
    if (!isLarge) { setCartSheet(true); return; }
    setCartPanel(true);
    window.requestAnimationFrame(() => document.getElementById("cart-heading")?.focus());
  };
  const panelShown = cartPanel || populated;
  function closeCartPanel() { setCartPanel(false); window.setTimeout(focusCartTrigger, 0); }
  const cartProps = {
    cart: liveCart, disabled: cartDisabled, stale: staleCart, edit, notice: cartNotice, replacing: replacing?.dishId ?? null, reviewDisabled,
    onReview: () => { if (liveCart) void changeCart({ action: "preview", args: { expected_version: liveCart.version } }); },
    onRefresh: () => void refreshCart(roomId, true),
  };

  const count = liveCart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const cartLabel = liveCart === null ? (staleCart ? "Cart, loading" : "Cart") : `Cart, ${count} ${count === 1 ? "item" : "items"}${populated ? `, total ${rupees.format(liveCart.total)}` : ""}${staleCart ? ", may be out of date" : ""}`;
  const cartButton = (compact: boolean) => (
    <Button ref={compact ? compactTrigger : wideTrigger} variant="ghost" aria-label={cartLabel} aria-expanded={compact ? cartSheet : undefined}
      className={cn("relative h-12 gap-2.5 px-3 text-lg font-medium", compact && "px-2.5")} onClick={openCart}>
      <ShoppingBag aria-hidden="true" className="size-7 stroke-[1.75]" />
      {compact ? (
        <>
          {populated && <span aria-hidden="true" className="text-base font-semibold tabular-nums">{rupees.format(liveCart!.total)}</span>}
        </>
      ) : (
        <span aria-hidden="true" className="flex flex-col items-start leading-tight">
          <span>Cart ({liveCart === null ? "…" : count})</span>
          {populated && <span className="text-sm font-semibold tabular-nums text-muted-foreground">{rupees.format(liveCart!.total)}</span>}
        </span>
      )}
    </Button>
  );

  const greetingElement = (
    <div key="greeting" className={cn("mx-auto w-full max-w-[880px] px-4 pt-5 text-center sm:px-6 lg:pt-10", !welcome && !turns.length && !reviewId && "mt-auto")}>
      <h2 className="font-display text-[2rem] leading-[1.05] wrap-anywhere sm:text-[2.75rem] xl:text-[3.4rem]">{greetingFor(name, meal)}<ChiliDecor /></h2>
    </div>
  );

  const composerElement = (
    <div key="composer" className={cn("w-full shrink-0", opening ? "mx-auto max-w-[880px] px-4 pt-4 sm:px-6 sm:pt-6" : "genie-composer border-t border-border bg-card px-4 pt-3 sm:px-6 pb-safe")}>
      <form onSubmit={send} onFocus={onComposerFocus} onBlur={onComposerBlur}
        className={cn("mx-auto max-w-[880px] rounded-2xl border border-input bg-card transition-shadow focus-within:border-primary/70 focus-within:shadow-[0_0_0_3px_rgba(170,48,24,0.14)]",
          opening && "shadow-[0_6px_24px_rgba(67,14,50,0.08)]")}>
        {voiceDraft && (
          <p className="mx-3 mt-3 inline-flex items-center gap-2 rounded-full bg-peach px-3 py-1 text-sm font-semibold"><Mic aria-hidden="true" className="size-4" />Voice draft</p>
        )}
        <div className="flex flex-wrap items-end gap-2 p-2 pl-4">
          <label htmlFor="genie-message" className="sr-only">Message Genie</label>
          <textarea id="genie-message" ref={composer} aria-describedby="discovery-privacy" value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!event.repeat) event.currentTarget.form?.requestSubmit();
              }
            }}
            maxLength={2_000} rows={1} placeholder={opening ? "What are you craving?" : "Message Genie…"}
            className="max-h-[min(10rem,20dvh)] min-h-11 min-w-36 flex-1 resize-none bg-transparent py-2.5 text-base leading-6 outline-none select-text placeholder:text-muted-foreground [field-sizing:content]" />
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1.5">
            {voiceDraft && !busy && <Button type="button" variant="ghost" className="px-2 text-muted-foreground" onClick={() => {
                setDraft(""); setVoiceDraft(null); setNotice(""); composer.current?.focus();
              }}><X aria-hidden="true" />Clear<span className="sr-only"> voice draft</span></Button>}
            {voice && <VoiceInput disabled={busy || running || deciding || cartBusy} ensureRoom={ensureRoom} onNotice={setNotice}
              onStart={() => { stopPlayback(); displayedStage.current = null; }} onDraft={acceptVoiceDraft} />}
            {voice && <span aria-hidden="true" className="mx-0.5 h-7 w-px bg-border" />}
            {busy && !welcoming
              ? <Button className="size-11 rounded-full" size="icon" variant="outline" type="button" aria-label="Stop" onClick={() => active.current?.abort()}><Square aria-hidden="true" className="size-4 fill-current" /></Button>
              : voiceDraft
                ? <Button className="rounded-full px-4" type="submit" disabled={!draft.trim() || running || cartBusy || deciding || Boolean(queued)}>Send<ArrowUp aria-hidden="true" /></Button>
                : <Button className="size-11 rounded-full" size="icon" variant="tomato" type="submit" aria-label="Send" disabled={!draft.trim() || running || cartBusy || deciding || Boolean(queued)}><ArrowUp aria-hidden="true" className="size-6" /></Button>}
          </div>
        </div>
      </form>
      <div className={cn("mx-auto max-w-[880px] px-1", opening ? "mt-2 space-y-1 text-center" : "mt-1.5 text-[11px] leading-4")}>
        <p role="status" className="mb-1 text-sm font-medium text-tomato-ink empty:hidden">
          {notice || (queued ? "Sending your message after the suggestions load…" : busy || running ? "Working on it…" :
            !cartSheet && !menuFor && !(panelShown && isLarge) ? cartNotice : "")}
        </p>
        <p id="discovery-privacy" className={cn("text-muted-foreground", opening ? "text-xs leading-4" : "inline")}>Chat text may be sent to Google Gemini or Groq after recognized personal details are removed.</p>
        {voice && !opening && " "}{voice && <p id="voice-privacy" className={cn("text-muted-foreground", opening ? "text-xs leading-4" : "inline")}>Voice recordings are sent to Sarvam for transcription. Edit before sending. Voice cannot approve orders.</p>}
      </div>
    </div>
  );

  const renderTurn = (turn: PublicTurn, hero = false) => (
    <Message key={turn.id} turn={turn} latest={turn.id === turns.at(-1)?.id} listActive={turn.id === latestListTurn} actions={offerActions} onAction={runAction}
      listenIn={voice && turn.id !== pending?.id ? roomId : null} hero={hero}
      swapping={Boolean(replacing) && turn.id === latestListTurn && turn.result?.list?.replacing?.dish_id === replacing?.dishId} />
  );
  const review: ReactNode = reviewId && <ReviewCard key={reviewId + ":" + detail?.revision} id={reviewId} onStage={rememberStage} onClose={() => setReviewId(null)}
    disabled={cartDisabled} onDeciding={setDeciding} focusOnOpen={focusReview} onFocused={() => setFocusReview(false)}
    onFresh={liveCart && !reviewDisabled ? () => void changeCart({ action: "preview", args: { expected_version: liveCart.version } }) : undefined}
    onPlaced={(id) => { rememberOrder(id); setCartNotice(""); setStaleCart(true); void refreshCart(); }} />;
  const receipts = receiptIds.map(id => <LiveReceipt key={id} id={id} placed={placedOrder} live={liveTracking} />);
  const replaceBanner = replacing && (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-tomato-ink/40 bg-blush p-4 text-base">
      <span>Replacing <strong>{replacing.quantity} × {replacing.name}</strong>. Pick a replacement above, or keep it.</span>
      <Button variant="outline" disabled={busy || running}
        onClick={() => runAction({ kind: "cancel_replace", label: `Keep ${replacing.name}`.slice(0, 80) })}>Keep {replacing.name}</Button>
    </div>
  );

  const threadElement = opening ? (
    <div key="thread" className={cn("mx-auto w-full max-w-[1080px] space-y-4 px-4 pt-4 pb-10 sm:space-y-6 sm:px-6", !welcome && !turns.length && !reviewId && "mb-auto")}>
      <ul aria-label="Suggestions" className="flex flex-wrap justify-center gap-2 sm:gap-3">
        {suggestions(profile, memory).map((prompt) => {
          const Icon = prompt.icon;
          return (
            <li key={prompt.label}>
              <Button variant="outline" className="gap-1 rounded-2xl px-2 text-sm font-medium sm:h-12 sm:gap-2 sm:px-5 sm:text-base" onClick={() => { setDraft(prompt.text); composer.current?.focus(); }}>
                <Icon aria-hidden="true" className={cn("size-5", prompt.icon === Flame ? "text-tomato" : prompt.icon === Leaf ? "text-success" : "")} />{prompt.label}
              </Button>
            </li>
          );
        })}
      </ul>
      <div className="min-w-0 space-y-8" aria-live="polite" aria-busy={busy}>
        {turns.map((turn) => renderTurn(turn, Boolean(turn.result?.list?.welcome)))}
        {welcoming && !turns.some((turn) => turn.result?.offers.length) && (
          <div className="space-y-3" aria-hidden="true">
            <div className="h-9 w-56 animate-pulse rounded-lg bg-stone" />
            <div className="flex gap-4 overflow-hidden">{[0, 1, 2].map((card) => <div key={card} className="h-[22rem] shrink-0 basis-[86%] animate-pulse rounded-2xl bg-stone sm:basis-[calc(50%-0.5rem)] xl:basis-[calc(33.333%-0.667rem)]" />)}</div>
          </div>
        )}
      </div>
      {review}
      {receipts.length > 0 && <div className="space-y-4">{receipts}</div>}
      {replaceBanner}
    </div>
  ) : (
    <div key="thread" role="region" aria-label="Conversation" ref={thread} onScroll={onThreadScroll} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto w-full max-w-[880px] space-y-7 px-4 pt-5 pb-6 sm:px-6">
        {hasEarlier && (
          <div className="flex justify-center">
            <Button variant="outline" className="rounded-full" disabled={loadingEarlier} onClick={() => void loadEarlier()}>
              {loadingEarlier ? "Loading earlier messages…" : "Load earlier messages"}
            </Button>
          </div>
        )}
        <div className="min-w-0 space-y-7" aria-live="polite" aria-busy={busy}>
          {turns.map((turn) => renderTurn(turn))}
        </div>
        {review}
        {receipts.length > 0 && <div className="space-y-4">{receipts}</div>}
        {replaceBanner}
      </div>
    </div>
  );

  return (
    <div className="flex h-dvh overflow-hidden bg-card select-none">
      <a href="#genie-message" className="sr-only z-50 rounded-lg bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2">Skip to message</a>
      <button type="button" className="sr-only z-50 rounded-lg bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2" onClick={openCart}>Skip to cart</button>
      <aside aria-label="Navigation" className="hidden w-[256px] shrink-0 border-r border-border bg-ivory xl:flex">
        {isWide && <WorkspaceNav threads={recentThreads} activeId={roomId} busy={busy || starting} onNewChat={newChat} more={Boolean(threadCursor)} loadingMore={loadingThreads} onMore={() => void moreThreads()} name={name} />}
      </aside>
      <div className="flex min-w-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
          <header className="genie-header shrink-0 bg-card">
            <h1 className="sr-only">Genie</h1>
            <div className="genie-toolbar flex h-16 items-center justify-between gap-2 border-b border-border px-2 sm:px-4 xl:hidden">
              <Button ref={navTrigger} variant="ghost" size="icon" className="size-12" aria-label="Open navigation" aria-expanded={navOpen} onClick={() => setNavOpen(true)}><Menu aria-hidden="true" className="size-7" /></Button>
              <Link href="/genie" className="inline-flex min-h-11 items-center rounded-lg" aria-label="Twiggy Genie, Genie home"><Wordmark markClassName="size-9" className="[&>span:last-child]:text-[1.35rem]" /></Link>
              <div className="relative flex justify-end">
                {cartButton(true)}
                {/* Outside the button so its visible text stays part of its accessible name. */}
                {populated && <span aria-hidden="true" className="pointer-events-none absolute top-1 left-7 grid min-w-5 place-items-center rounded-full bg-tomato-ink px-1 text-xs font-bold text-white">{count}</span>}
              </div>
            </div>
            <div className="genie-restrictions flex items-center justify-between gap-3 border-b border-border px-4 py-2.5 sm:px-6 xl:min-h-[76px]">
              <ConstraintChips profile={profile} detail={detail} />
              <div className={cn("hidden shrink-0 xl:block", panelShown && isLarge && "xl:hidden")}>{cartButton(false)}</div>
            </div>
          </header>
          <main id="genie-main" className={cn("flex min-h-0 flex-1 flex-col", opening && "overflow-y-auto")}>
            {opening ? [greetingElement, composerElement, threadElement] : [threadElement, composerElement]}
          </main>
          {jump && !opening && (
            <Button variant="outline" className="absolute bottom-36 left-1/2 z-10 -translate-x-1/2 rounded-full bg-card shadow-lg" onClick={jumpToLatest}>
              <ArrowDown aria-hidden="true" />Jump to latest
            </Button>
          )}
        </div>
        {panelShown && isLarge && (
          <div className="hidden w-[352px] shrink-0 overflow-y-auto border-l border-border bg-card px-6 py-7 lg:block">
            <CartPanel {...cartProps} onClose={populated ? undefined : closeCartPanel} />
          </div>
        )}
      </div>

      {!isWide && (
        <Sheet open={navOpen} onOpenChange={setNavOpen}>
          <SheetContent side="left" className="w-[86%] max-w-[320px] gap-0 bg-ivory p-0"
            onCloseAutoFocus={(event) => {
              // Back to the menu button, unless a choice in the drawer already moved focus on.
              event.preventDefault();
              if (!document.activeElement || document.activeElement === document.body) navTrigger.current?.focus();
            }}>
            <SheetTitle className="sr-only">Navigation</SheetTitle>
            <SheetDescription className="sr-only">New chat, orders, recent chats and your account.</SheetDescription>
            <WorkspaceNav threads={recentThreads} activeId={roomId} busy={busy || starting} onNewChat={newChat} more={Boolean(threadCursor)} loadingMore={loadingThreads} onMore={() => void moreThreads()} name={name} />
          </SheetContent>
        </Sheet>
      )}
      {!isLarge && (
        <Sheet open={cartSheet} onOpenChange={setCartSheet}>
          <SheetContent side={isMedium ? "right" : "bottom"} showCloseButton={false}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (reviewAfterSheet.current) {
                reviewAfterSheet.current = false;
                setFocusReview(true);
              } else focusCartTrigger();
            }}
            className={cn("gap-0 overflow-y-auto bg-card", isMedium ? "w-[420px] max-w-[92vw] px-6 py-7" : "px-4 pt-3 pb-6 pb-safe")}>
            {!isMedium && <div aria-hidden="true" className="mx-auto mb-4 h-1.5 w-12 shrink-0 rounded-full bg-border" />}
            <SheetTitle className="sr-only">Your cart</SheetTitle>
            <SheetDescription className="sr-only">Shared across chats. Change quantities or review your order.</SheetDescription>
            <CartPanel {...cartProps} onClose={() => setCartSheet(false)} />
          </SheetContent>
        </Sheet>
      )}
      <MenuDrawer restaurantId={menuFor} conversationId={roomId} swapping={replacing && liveCart?.restaurant_id === menuFor ? replacing.dishId : null}
        disabled={cartDisabled} notice={cartNotice} onClose={() => setMenuFor(null)}
        restoreFocus={() => menuTrigger.current?.focus({ preventScroll: true })}
        onAdd={(dish: Dish, restaurant: Restaurant) => add({ best: dish, restaurant })} onSwap={(dish) => swapTo(dish.dish_id)} />
      <AlertDialog open={replacement !== null} onOpenChange={(open) => { if (!open) setReplacement(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace your current cart?</AlertDialogTitle>
            <AlertDialogDescription>Your current dishes will be removed and replaced with {replacement?.dish.name} from {replacement?.restaurant}.</AlertDialogDescription>
          </AlertDialogHeader>
          {liveCart && liveCart.items.length > 0 && (
            <ul aria-label="Dishes that will be removed" className="space-y-1 rounded-xl bg-ivory p-3 text-sm">
              {liveCart.items.map((item) => <li key={item.dish_id} className="flex justify-between gap-3"><span>{item.quantity} × {item.name}</span><span className="tabular-nums">{rupees.format(item.subtotal)}</span></li>)}
            </ul>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep existing cart</AlertDialogCancel>
            <AlertDialogAction disabled={cartDisabled || replacement?.version !== liveCart?.version} onClick={() => {
              if (replacement) void changeCart({ action: "add", args: { dish_id: replacement.dish.dish_id,
                expected_version: replacement.version, replace_cart: true } });
            }}>Replace cart</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
