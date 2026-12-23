"use client";

import { ArrowUp, Plus, ShoppingBasket, Square } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { BrowserCartAction } from "../../contracts/cart";
import type { ConversationDetail, PublicTurn } from "../../contracts/chat";
import type { Cart, Offer } from "../../contracts/discovery";
import { readChatStream } from "../../lib/chat-stream";
import { SignOut } from "../account/sign-out";
import { ReviewCard } from "../checkout/review-card";
import { Button } from "../ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";

type Thread = { id: string; title: string };
const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const quickPrompts = ["Show vegetarian dosas", "Find something spicy under ₹300", "Show Jain options"];

async function readDetail(id: string) {
  const response = await fetch(`/api/conversations/${id}`, { cache: "no-store" });
  if (!response.ok) return null;
  return await response.json() as ConversationDetail;
}

async function createThread() {
  const response = await fetch("/api/conversations", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  if (!response.ok) throw new Error("Could not start a conversation.");
  return await response.json() as { id: string; revision: number };
}

type OfferActions = { add: (offer: Offer) => void; menu: (offer: Offer) => void; disabled: boolean; swapping: boolean };

function OfferCard({ offer, actions }: { offer: Offer; actions: OfferActions }) {
  return (
    <li className="rounded-2xl border border-border bg-card p-4">
      <h3 className="font-semibold leading-6">{offer.best.name}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{offer.restaurant.name}</p>
      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <strong>{rupees.format(offer.best.price)}</strong>
        <span className="text-muted-foreground">{offer.best.eta} min estimated</span>
      </p>
      <p className="mt-2 text-sm text-muted-foreground">Dish {offer.best.rating}/5 · Restaurant {offer.restaurant.rating}/5 · Spice {offer.best.spice_level}/5</p>
      <p className="text-sm text-muted-foreground">{offer.best.jain_friendly ? "Jain" : offer.best.veg_type === "veg" ? "Vegetarian" : offer.best.veg_type === "egg" ? "Contains egg" : "Non-vegetarian"} · {offer.best.allergens.length ? `Declared allergens: ${offer.best.allergens.join(", ")}` : "No allergens listed"}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button className="h-11" disabled={actions.disabled} onClick={() => actions.add(offer)}>{actions.swapping ? "Swap to this dish" : "Add to cart"}</Button>
        <Button className="h-11" variant="outline" disabled={actions.disabled} onClick={() => actions.menu(offer)}>View menu</Button>
      </div>
    </li>
  );
}

function Message({ turn, actions }: { turn: PublicTurn; actions: OfferActions }) {
  return (
    <article className="space-y-3">
      <p className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-2xl bg-secondary px-4 py-3">{turn.user_text}</p>
      {turn.assistant_text && <p className="whitespace-pre-wrap">{turn.assistant_text}</p>}
      {!turn.assistant_text && turn.result?.error && <p className="text-destructive">{turn.result.error.message}</p>}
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
      {turn.result?.offers.length ? (
        <ul aria-label="Matching dishes" className="grid gap-3 sm:grid-cols-2">
          {turn.result.offers.map((offer) => <OfferCard key={offer.best.dish_id} offer={offer} actions={actions} />)}
        </ul>
      ) : null}
    </article>
  );
}

function CartSummary({ cart, disabled, stale, edit, notice }: {
  cart: Cart | null; disabled: boolean; stale: boolean; notice: string;
  edit: (dishId: string, action: "set" | "remove" | "swap", quantity?: number) => void;
}) {
  return (
    <aside className="rounded-2xl border border-border bg-card p-4 lg:sticky lg:top-6 lg:self-start">
      <h2 className="flex items-center gap-2 font-bold"><ShoppingBasket aria-hidden="true" className="size-5 text-primary" /> Cart</h2>
      {cart === null ? <p className="mt-3 text-sm text-muted-foreground">Loading your cart…</p> : (
        <>
          {!cart.items.length && <p className="mt-3 text-sm text-muted-foreground">Your cart is empty.</p>}
          {cart.items.length > 0 && <ul className="mt-3 space-y-2 text-sm">{cart.items.map((item) => (
            <li key={item.dish_id} className="space-y-2 rounded-lg border border-border p-2">
              <div className="flex justify-between gap-2"><span>{item.quantity} × {item.name}</span><span>{rupees.format(item.subtotal)}</span></div>
              <div className="flex flex-wrap gap-1">
                <Button className="min-h-11 min-w-11" variant="outline" aria-label={`Decrease ${item.name} quantity`} disabled={disabled || item.quantity <= 1} onClick={() => edit(item.dish_id, "set", item.quantity - 1)}>−</Button>
                <Button className="min-h-11 min-w-11" variant="outline" aria-label={`Increase ${item.name} quantity`} disabled={disabled || item.quantity >= 50} onClick={() => edit(item.dish_id, "set", item.quantity + 1)}>+</Button>
                <Button className="min-h-11" variant="ghost" disabled={disabled} onClick={() => edit(item.dish_id, "swap")}>Swap</Button>
                <Button className="min-h-11" variant="ghost" disabled={disabled} onClick={() => edit(item.dish_id, "remove")}>Remove</Button>
              </div>
            </li>
          ))}</ul>}
          <p className="mt-4 flex justify-between gap-2 border-t border-border pt-3"><span>Total</span><strong>{rupees.format(cart.total)}</strong></p>
          {cart.limit_inr !== null && <p className="mt-2 text-sm text-muted-foreground">Budget {rupees.format(cart.limit_inr)}</p>}
          {cart.eta !== null && <p className="mt-2 text-sm text-muted-foreground">{cart.eta} min estimated delivery</p>}
          {cart.blocked.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-destructive">{cart.blocked.map((reason, index) => <li key={index}>{reason}</li>)}</ul>}
        </>
      )}
      <p role="status" className="mt-2 text-sm text-muted-foreground">{notice || (stale ? "Cart figures may be out of date." : "")}</p>
    </aside>
  );
}

export function DiscoveryWorkspace({ city, initial, threads }: { city: string; initial: ConversationDetail | null; threads: Thread[] }) {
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
  const [swap, setSwap] = useState<{ dishId: string; version: number } | null>(null);
  const [replacement, setReplacement] = useState<{ offer: Offer; version: number } | null>(null);
  const [reviewId, setReviewId] = useState(initial?.state.reviewId ?? null);
  const displayedStage = useRef<{ id: string; stage: number } | null>(null);
  const rememberStage = useCallback((stage: { id: string; stage: number } | null) => { displayedStage.current = stage; }, []);
  const [lastOrderId, setLastOrderId] = useState(initial?.state.lastOrderId ?? null);
  const cartLock = useRef(false);
  const active = useRef<AbortController | null>(null);
  const retry = useRef<{ roomId: string; revision: number; clientId: string; text: string } | null>(null);
  const running = detail?.turns.some((turn) => turn.status === "running") ?? false;

  useEffect(() => () => active.current?.abort(), []);
  const acceptCart = useCallback((cart: Cart) => {
    setLiveCart((previous) => !previous || cart.version >= previous.version ? cart : previous);
    setStaleCart(false);
  }, []);
  const refreshCart = useCallback(async (conversationId: string | null = roomId) => {
    try {
      const response = await fetch("/api/cart/action", {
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
          setLastOrderId(loaded.state.lastOrderId);
          void refreshCart(roomId);
        }
      }).catch(() => {});
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [busy, detail, refreshCart, roomId, running]);

  async function newChat() {
    try {
      const room = await createThread();
      router.push(`/genie/${room.id}`);
    } catch {
      setNotice("Could not start a conversation. Try again.");
    }
  }

  async function send(event?: FormEvent<HTMLFormElement>, menu?: Offer) {
    event?.preventDefault();
    const text = menu ? `View menu at ${menu.restaurant.name}` : draft.trim();
    if (!text || busy || running || cartLock.current || text.length > 2_000 || active.current) return;

    const abort = new AbortController();
    active.current = abort;
    setNotice("");
    setBusy(true);
    let id = roomId;
    let accepted = false;
    let done = false;

    try {
      if (!id) {
        const room = await createThread();
        id = room.id;
        setRoomId(id);
        window.history.replaceState(null, "", `/genie/${id}`);
      }
      const revision = detail?.revision ?? 0;
      const existing = retry.current;
      const clientId = existing && existing.roomId === id && existing.text === text && existing.revision === revision
        ? existing.clientId : crypto.randomUUID();
      retry.current = { roomId: id, revision, clientId, text };
      setPending({ id: clientId, user_text: text, assistant_text: null, status: "running", result: null, tool_summary: [] });

      const stage = displayedStage.current;
      let decision: { review_id: string; stage_nonce: string } | undefined;
      if (!menu && !detail?.state.pending && stage && stage.id === reviewId && /^(?:yes|no|approve|decline|confirm)[.!]?$/i.test(text)) {
        const challenge = await fetch(`/api/reviews/${stage.id}/challenge`, {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: abort.signal,
          body: JSON.stringify({ stage: stage.stage }),
        });
        if (!challenge.ok) { setNotice("The review changed. Open the current review again."); return; }
        decision = { review_id: stage.id, stage_nonce: (await challenge.json()).stage_nonce };
      }
      const response = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: abort.signal,
        body: JSON.stringify({ conversation_id: id, client_id: clientId, revision, text, ...decision,
          ...(menu && { selection: { kind: "menu", ref: menu.best.dish_id } }),
        }),
      });
      if (!response.ok) {
        const result = await response.json();
        setNotice(result.error?.message ?? "Could not start that search.");
        setPending(null);
        return;
      }

      await readChatStream(response, (event) => {
        switch (event.name) {
          case "accepted":
            accepted = true;
            setDraft("");
            setPending((turn) => turn && { ...turn, id: event.data.turn_id });
            break;
          case "tool":
            setPending((turn) => turn && { ...turn, tool_summary: [...turn.tool_summary, event.data] });
            break;
          case "text":
            setPending((turn) => turn && { ...turn, assistant_text: (turn.assistant_text ?? "") + event.data.delta });
            break;
          case "choices":
            setPending((turn) => turn && { ...turn, result: { offers: event.data.offers, cart: null, error: null } });
            break;
          case "cart":
            acceptCart(event.data.cart);
            break;
          case "review":
            setReviewId(event.data.review_id);
            break;
          case "order":
            setLastOrderId(event.data.order.order_id);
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
      setNotice(abort.signal.aborted ? "Search stopped. Checking the conversation." : "Connection interrupted. Checking the conversation.");
    } finally {
      try {
        if (id) {
          const loaded = await readDetail(id);
          if (loaded) {
            setDetail(loaded);
            setReviewId(loaded.state.reviewId);
            setLastOrderId(loaded.state.lastOrderId);
            const cart = loaded.turns.findLast((turn) => turn.result?.cart)?.result?.cart;
            if (cart) setLiveCart((previous) => !previous || previous.version <= cart.version ? cart : previous);
            if (!done || loaded.turns.at(-1)?.result?.error || !cart || cart.version !== loaded.state.cartVersion) {
              await refreshCart(id);
            }
            setPending(null);
          }
        }
        if (done) {
          retry.current = null;
          void fetch("/api/conversations", { cache: "no-store" }).then(async (response) => {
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
  async function changeCart(command: Command, offer?: Offer) {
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
      const response = await fetch("/api/cart/action", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, conversation_id: conversationId, client_id: crypto.randomUUID() }),
      });
      const result = await response.json() as { data?: Cart | { review_id: string }; error?: { code: string; message: string } };
      if (!response.ok || !result.data) {
        if (result.error?.code === "RESTAURANT_SWITCH" && offer && command.action === "add" && !command.args.replace_cart) {
          setReplacement({ offer, version: command.args.expected_version });
        } else {
          setCartNotice(result.error?.message ?? "Could not update your cart.");
        }
        if (response.status === 409 || response.status >= 500) await refreshCart();
        return;
      }
      if ("review_id" in result.data) {
        setReviewId(result.data.review_id);
        return;
      }
      acceptCart(result.data);
      setSwap(null);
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
    if (swap) {
      void changeCart({ action: "swap", args: { dish_id: swap.dishId, replacement_id: offer.best.dish_id, expected_version: swap.version } });
    } else {
      void changeCart({ action: "add", args: { dish_id: offer.best.dish_id, expected_version: liveCart.version } }, offer);
    }
  }

  function edit(dishId: string, action: "set" | "remove" | "swap", quantity?: number) {
    if (!liveCart) return;
    const args = { dish_id: dishId, expected_version: liveCart.version };
    if (action === "swap") {
      setSwap({ dishId, version: liveCart.version });
      setCartNotice("Choose a different dish from the same restaurant.");
      const offer = detail?.turns.flatMap((turn) => turn.result?.offers ?? []).find((item) => item.restaurant.restaurant_id === liveCart.restaurant_id);
      if (offer) void send(undefined, offer);
    } else if (action === "set" && quantity !== undefined) {
      void changeCart({ action, args: { ...args, quantity } });
    } else if (action === "remove") {
      void changeCart({ action, args });
    }
  }

  const cartDisabled = staleCart || busy || running || cartBusy;
  const offerActions = { add, menu: (offer: Offer) => void send(undefined, offer), disabled: cartDisabled, swapping: Boolean(swap) };

  return (
    <div className="mx-auto grid min-h-dvh max-w-[1500px] gap-4 px-4 py-4 lg:grid-cols-[190px_minmax(0,1fr)_260px] lg:gap-6 lg:px-6 lg:py-6">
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
          <p className="mt-1 text-sm text-muted-foreground">{city}</p>
        </header>
        <div className="flex-1 space-y-6">
          {detail?.turns.map((turn) => <Message key={turn.id} turn={turn} actions={offerActions} />)}
          {pending && <Message turn={pending} actions={offerActions} />}
          {lastOrderId && <p className="rounded-lg border border-border p-3">
            Order placed. <Link href={`/orders/${lastOrderId}`} className="font-semibold text-primary underline">Track order</Link>
          </p>}
          {reviewId && <ReviewCard key={reviewId + ":" + detail?.revision} id={reviewId} onStage={rememberStage} onClose={() => setReviewId(null)}
            onPlaced={(id) => { setLastOrderId(id); void refreshCart(); }} />}
          {!detail?.turns.length && !pending && (
            <section className="space-y-4">
              <h2 className="text-xl font-semibold">What would you like to eat?</h2>
              <div className="flex flex-wrap gap-2">
                {quickPrompts.map((prompt) => <Button key={prompt} className="h-11" variant="outline" onClick={() => setDraft(prompt)}>{prompt}</Button>)}
              </div>
            </section>
          )}
        </div>
        <form className="mt-6 rounded-2xl border border-input p-3" onSubmit={send}>
          <label htmlFor="genie-message" className="sr-only">Message Genie</label>
          <textarea id="genie-message" aria-describedby="discovery-privacy" value={draft} onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            maxLength={2_000} rows={2} placeholder="Tell Genie what you're looking for" className="w-full resize-y rounded-lg bg-card p-2 placeholder:text-muted-foreground" />
          <div className="flex items-center justify-between gap-3">
            <p role="status" className="text-sm text-muted-foreground">{notice || (running ? "Search in progress…" : "")}</p>
            {busy ? <Button className="h-11" variant="outline" type="button" onClick={() => active.current?.abort()}><Square aria-hidden="true" /> Stop</Button>
              : <Button className="h-11" type="submit" disabled={!draft.trim() || running}><ArrowUp aria-hidden="true" /> Send</Button>}
          </div>
          <p id="discovery-privacy" className="mt-2 text-xs text-muted-foreground">Chat text may be sent to Groq for discovery.</p>
        </form>
      </main>
      <div className="space-y-2">
        <CartSummary cart={liveCart} disabled={cartDisabled} stale={staleCart} edit={edit} notice={cartNotice} />
        <Button className="min-h-11 w-full" disabled={cartDisabled || !liveCart?.items.length || Boolean(liveCart.blocked.length)}
          onClick={() => { if (liveCart) void changeCart({ action: "preview", args: { expected_version: liveCart.version } }); }}>
          Review order
        </Button>
        {staleCart && <Button variant="outline" onClick={() => void refreshCart()}>Refresh cart</Button>}
        {swap && <Button variant="outline" onClick={() => { setSwap(null); setCartNotice(""); }}>Keep current dish</Button>}
      </div>
      <AlertDialog open={replacement !== null} onOpenChange={(open) => { if (!open) setReplacement(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace your current cart?</AlertDialogTitle>
            <AlertDialogDescription>Your current dishes will be removed and replaced with {replacement?.offer.best.name} from {replacement?.offer.restaurant.name}.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep existing cart</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (replacement) void changeCart({ action: "add", args: { dish_id: replacement.offer.best.dish_id,
                expected_version: replacement.version, replace_cart: true } });
            }}>Replace cart</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
