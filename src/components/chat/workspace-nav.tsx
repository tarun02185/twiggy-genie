"use client";

import { ChevronRight, Ellipsis, MessageCircle, Plus, ShoppingBag } from "lucide-react";
import Link from "next/link";
import { cn } from "cn";
import { Wordmark } from "../brand/brand";
import { Illustration } from "../brand/dish-art";
import { SignOut } from "../account/sign-out";
import { Button } from "../ui/button";

export type Thread = { id: string; title: string };

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts.at(-1)![0] : parts[0]?.[1] ?? "")).toUpperCase() || "TG";
}

/**
 * Rail on wide screens and the drawer below 1280 px: New chat, Orders, recent chats with
 * More chats, and pinned account access (Profile and Sign out).
 */
export function WorkspaceNav({ threads, activeId, busy, onNewChat, more, loadingMore, onMore, name, className }: {
  threads: Thread[]; activeId: string | null; busy: boolean; onNewChat: () => void;
  more: boolean; loadingMore: boolean; onMore: () => void; name: string; className?: string;
}) {
  return (
    <div className={cn("flex h-full min-h-0 flex-col overflow-y-auto", className)}>
      <div className="px-4 pt-5">
        <Link href="/genie" className="inline-flex rounded-lg" aria-label="Twiggy Genie, Genie home"><Wordmark stacked /></Link>
        <Button className="mt-6 w-full justify-start gap-3 px-5" size="lg" disabled={busy} onClick={onNewChat}><Plus aria-hidden="true" className="size-5" />New chat</Button>
        <Link href="/orders" className="mt-3 flex min-h-12 items-center gap-3 rounded-xl px-4 text-base font-medium hover:bg-stone">
          <ShoppingBag aria-hidden="true" className="size-5" />Orders
        </Link>
      </div>
      <div className="mt-4 flex min-h-24 flex-1 flex-col px-4">
        <h2 className="px-1 text-[15px] font-semibold">Recent chats</h2>
        <nav aria-label="Conversations" className="mt-2 min-h-0 flex-1 overflow-y-auto pb-2 [scrollbar-width:thin]">
          {threads.length === 0 && <p className="px-1 py-2 text-sm text-muted-foreground">Your chats will appear here.</p>}
          <ul className="space-y-1">
            {threads.map((thread) => (
              <li key={thread.id}>
                <Link aria-current={thread.id === activeId ? "page" : undefined} href={`/genie/${thread.id}`}
                  className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] hover:bg-stone aria-[current=page]:bg-peach aria-[current=page]:font-semibold">
                  <MessageCircle aria-hidden="true" className="size-5 shrink-0" /><span className="min-w-0 truncate">{thread.title}</span>
                </Link>
              </li>
            ))}
          </ul>
          {more && (
            <button type="button" disabled={loadingMore} onClick={onMore}
              className="mt-1 flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] hover:bg-stone disabled:opacity-60">
              <Ellipsis aria-hidden="true" className="size-5" />{loadingMore ? "Loading chats…" : "More chats"}
            </button>
          )}
        </nav>
      </div>
      <Illustration name="tiffin" className="mx-auto hidden w-36 shrink-0 opacity-95 [@media(min-height:860px)]:block" />
      <div className="mt-2 border-t border-border px-3 py-3">
        <Link href="/profile" className="flex min-h-12 items-center gap-3 rounded-xl px-2 hover:bg-stone">
          <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-peach text-sm font-bold">{initials(name)}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-base font-semibold">{name || "Your account"}</span>
            <span className="block text-sm text-muted-foreground">Profile</span>
          </span>
          <ChevronRight aria-hidden="true" className="size-5" />
        </Link>
        <SignOut className="mt-1 [&_button]:w-full [&_button]:justify-start" />
      </div>
    </div>
  );
}
