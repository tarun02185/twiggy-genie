"use client";

import { Check, ChevronDown, LoaderCircle, TriangleAlert, User } from "lucide-react";
import Link from "next/link";
import { cn } from "cn";
import type { ChatAction, PublicTurn, ToolTrace } from "../../contracts/chat";
import { BrandMark } from "../brand/brand";
import { Button } from "../ui/button";
import { ListenButton } from "./listen-button";
import { OfferCarousel, type OfferActions } from "./offer-carousel";

/** Compact, expandable trace of the MCP tools behind one reply. No arguments or private data. */
export function ToolSummary({ turn, label }: { turn: PublicTurn; label?: string }) {
  const traces = turn.tool_summary;
  if (!traces.length) return null;
  const running = turn.status === "running";
  const ended = traces.filter((trace) => trace.phase === "end");
  const failed = ended.find((trace) => trace.code && trace.code !== "OK" && trace.code !== "ok");
  const last: ToolTrace = ended.at(-1) ?? traces.at(-1)!;
  const names = new Set(traces.map((trace) => trace.name));
  return (
    <details className="group w-fit max-w-full text-sm" open={running || undefined}>
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl bg-stone px-3 text-foreground hover:bg-[#ece4de] [&::-webkit-details-marker]:hidden">
        {running ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
          : failed ? <TriangleAlert aria-hidden="true" className="size-4 text-warning" /> : <Check aria-hidden="true" className="size-4 text-success" />}
        {!label && <span className="sr-only">Tool activity: </span>}
        {label ? <span>{label}</span> : <>
          <code className="font-sans">{last.name}</code>
          {last.phase === "end" && <span className="text-muted-foreground tabular-nums">· {last.elapsed_ms ?? 0} ms</span>}
          {names.size > 1 && <span className="text-muted-foreground">· {names.size} tools</span>}
        </>}
        <ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180" />
      </summary>
      <ul className="mt-2 space-y-1 rounded-xl border border-border bg-card px-3 py-2 text-muted-foreground">
        {traces.map((trace, index) => (
          <li key={index} className="flex flex-wrap items-center gap-x-3">
            <code className="break-all text-xs text-foreground">{trace.name}</code>
            <span>{trace.phase === "start" ? "Started" : `${trace.code ?? "Finished"} · ${trace.elapsed_ms ?? 0} ms`}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Suggested({ actions, disabled, onAction }: { actions: ChatAction[]; disabled: boolean; onAction: (action: ChatAction) => void }) {
  if (!actions.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Suggested next steps">
      {actions.map((action) => action.kind === "profile"
        ? <Link key={action.kind} href="/profile" className="inline-flex min-h-11 items-center px-1 text-base font-semibold text-tomato-ink underline decoration-2 underline-offset-4 hover:decoration-tomato">{action.label}</Link>
        : <Button key={action.kind} variant={action.kind === "approve" ? "default" : "outline"} disabled={disabled} onClick={() => onAction(action)}>{action.label}</Button>)}
    </div>
  );
}

export function Message({ turn, latest, listActive, swapping, actions, onAction, listenIn, hero = false }: {
  turn: PublicTurn; latest: boolean; listActive: boolean; swapping: boolean; actions: OfferActions; onAction: (action: ChatAction) => void;
  /** With voice on: the conversation whose completed replies offer Listen. */
  listenIn?: string | null;
  /** The welcome result rendered as the opening section of the conversation. */
  hero?: boolean;
}) {
  const offers = turn.result?.offers ?? [];
  const suggested = latest && turn.status !== "running" ? turn.result?.actions ?? [] : [];
  const listen = listenIn && turn.assistant_text && turn.status === "complete" ? <ListenButton conversationId={listenIn} turnId={turn.id} /> : null;
  const text = turn.assistant_text && <p className="min-w-0 text-base whitespace-pre-wrap break-words select-text">{turn.assistant_text}</p>;
  const carousel = offers.length > 0 && (
    <OfferCarousel offers={offers} list={turn.result?.list} reasons={turn.result?.reasons} latest={listActive} actions={actions}
      swapping={swapping && turn.result?.list?.kind === "replacements"} heading={hero ? "hero" : "list"}
      aside={<>{hero && <ToolSummary turn={turn} label="Tool activity" />}{listen}</>} intro={hero ? text : undefined} />
  );

  if (hero) {
    return (
      <div className="min-w-0 space-y-3">
        {carousel || text}
        <Suggested actions={suggested} disabled={actions.disabled} onAction={onAction} />
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-3">
      {/* Welcome suggestions open the chat without a typed message. */}
      {turn.user_text && !turn.result?.list?.welcome && (
        <div className="flex justify-end">
          <p className="flex max-w-[88%] items-start gap-3 rounded-2xl bg-stone px-4 py-3 text-base whitespace-pre-wrap break-words select-text">
            <User aria-hidden="true" className="mt-0.5 size-5 shrink-0 select-none" /><span className="min-w-0">{turn.user_text}</span>
          </p>
        </div>
      )}
      <div className="flex min-w-0 gap-3">
        <BrandMark className="mt-1 size-9 select-none" />
        <div className="min-w-0 flex-1 space-y-3">
          <ToolSummary turn={turn} />
          {/* Replies are copied with ordinary text selection; there is no per-message copy control. */}
          {turn.assistant_text && (
            <p className={cn("min-w-0 text-base whitespace-pre-wrap break-words select-text", !offers.length && "w-fit max-w-full rounded-2xl bg-blush px-4 py-3")}>{turn.assistant_text}</p>
          )}
          {!turn.assistant_text && turn.status === "running" && <p className="text-base text-muted-foreground">Genie is working on it…</p>}
          {!offers.length && listen}
          {!turn.assistant_text && turn.result?.error && <p className="w-fit rounded-2xl bg-danger-surface px-4 py-3 text-danger select-text">{turn.result.error.message}</p>}
          {turn.status === "interrupted" && <p className="text-sm text-muted-foreground">This reply was interrupted.</p>}
          <Suggested actions={suggested} disabled={actions.disabled} onAction={onAction} />
        </div>
      </div>
      {carousel}
    </div>
  );
}
