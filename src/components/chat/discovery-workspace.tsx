"use client";

import { ArrowUp, Plus, ShoppingBasket, Square } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ConversationDetail, PublicTurn } from "../../contracts/chat";
import type { Cart, Offer } from "../../contracts/discovery";
import { readChatStream } from "../../lib/chat-stream";
import { SignOut } from "../account/sign-out";
import { Button } from "../ui/button";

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

function OfferCard({ offer }: { offer: Offer }) {
  return (
    <li className="rounded-2xl border border-border bg-card p-4">
      <h3 className="font-semibold leading-6">{offer.best.name}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{offer.restaurant.name}</p>
      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <strong>{rupees.format(offer.best.price)}</strong>
        <span className="text-muted-foreground">{offer.best.eta} min estimated</span>
      </p>
    </li>
  );
}

function Message({ turn }: { turn: PublicTurn }) {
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
          {turn.result.offers.map((offer) => <OfferCard key={offer.best.dish_id} offer={offer} />)}
        </ul>
      ) : null}
    </article>
  );
}

function CartSummary({ cart }: { cart: Cart | null }) {
  return (
    <aside className="rounded-2xl border border-border bg-card p-4 lg:sticky lg:top-6 lg:self-start">
      <h2 className="flex items-center gap-2 font-bold"><ShoppingBasket aria-hidden="true" className="size-5 text-primary" /> Cart</h2>
      {cart === null ? <p className="mt-3 text-sm text-muted-foreground">Your cart will appear after a search.</p> : (
        <>
          {!cart.items.length && <p className="mt-3 text-sm text-muted-foreground">Your cart is empty.</p>}
          {cart.items.length > 0 && <ul className="mt-3 space-y-2 text-sm">{cart.items.map((item) => (
            <li key={item.dish_id} className="flex justify-between gap-2"><span>{item.quantity} × {item.name}</span><span>{rupees.format(item.subtotal)}</span></li>
          ))}</ul>}
          <p className="mt-4 flex justify-between gap-2 border-t border-border pt-3"><span>Total</span><strong>{rupees.format(cart.total)}</strong></p>
          {cart.limit_inr !== null && <p className="mt-2 text-sm text-muted-foreground">Budget {rupees.format(cart.limit_inr)}</p>}
        </>
      )}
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
  const active = useRef<AbortController | null>(null);
  const retry = useRef<{ roomId: string; revision: number; clientId: string; text: string } | null>(null);
  const running = detail?.turns.some((turn) => turn.status === "running") ?? false;

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!running || !roomId || busy) return;
    const timer = window.setTimeout(() => {
      void readDetail(roomId).then((loaded) => { if (loaded) setDetail(loaded); }).catch(() => {});
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [busy, detail, roomId, running]);

  async function newChat() {
    try {
      const room = await createThread();
      router.push(`/genie/${room.id}`);
    } catch {
      setNotice("Could not start a conversation. Try again.");
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy || running || text.length > 2_000 || active.current) return;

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

      const response = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: abort.signal,
        body: JSON.stringify({ conversation_id: id, client_id: clientId, revision, text }),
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
            setLiveCart((previous) => !previous || previous.version <= event.data.cart.version ? event.data.cart : previous);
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
            const cart = loaded.turns.findLast((turn) => turn.result?.cart)?.result?.cart;
            if (cart) setLiveCart((previous) => !previous || previous.version <= cart.version ? cart : previous);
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
          <SignOut />
        </div>
      </aside>
      <main className="flex min-w-0 flex-col rounded-2xl border border-border bg-card p-4 sm:p-6 lg:min-h-[calc(100dvh-3rem)]">
        <header className="mb-6 border-b border-border pb-4">
          <h1 className="text-2xl font-bold">Genie</h1>
          <p className="mt-1 text-sm text-muted-foreground">{city}</p>
        </header>
        <div className="flex-1 space-y-6">
          {detail?.turns.map((turn) => <Message key={turn.id} turn={turn} />)}
          {pending && <Message turn={pending} />}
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
      <CartSummary cart={liveCart} />
    </div>
  );
}
