import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { mealAt } from "../../commerce/dish-map";
import { getConversation, listConversations } from "../../db/repositories/conversations";
import { accountEntry, safeAccountReturn } from "../../lib/account-navigation";
import { authOrigin } from "../../server/auth";
import { readBrowserAccount } from "../../server/browser-account";
import { recommendationSettings } from "../../server/recommendations";
import { trackingStreamEnabled } from "../../server/order-events";
import { voiceEnabled } from "../../server/voice";
import { ChatError, getChatContext } from "../../server/chat-context";
import { AccountFrame } from "../account/frame";
import { DiscoveryWorkspace } from "./discovery-workspace";

export async function DiscoveryPage({ id }: { id?: string }) {
  const account = await readBrowserAccount();
  const next = safeAccountReturn(id ? `/genie/${id}` : "/genie") ?? "/genie";
  if (!account) redirect(accountEntry("/login", next));
  if (!account.profile) redirect(accountEntry("/onboarding", next));
  const requestHeaders = new Headers({ Cookie: (await headers()).get("cookie") ?? "" });
  const context = await getChatContext(new Request(authOrigin(), { headers: requestHeaders }));
  const { conversations, next_cursor: threadsCursor } = await listConversations(context);
  if (!id && conversations[0]) redirect(`/genie/${conversations[0].id}`);
  const profile = { city: account.profile.city, diet: account.profile.diet, allergens: account.profile.allergens, budget: account.profile.budget };
  const settings = recommendationSettings();
  // Welcome suggestions open an empty chat only when a recommendation feature is on.
  const welcome = settings.memory || settings.time;
  // The greeting names a meal only when time hints are on; otherwise it stays neutral.
  const shared = { profile, threads: conversations, threadsCursor, welcome, liveTracking: trackingStreamEnabled(), voice: voiceEnabled(),
    memory: settings.memory, name: account.name, meal: settings.time ? mealAt(settings.now) : null };
  if (!id) return <DiscoveryWorkspace {...shared} initial={null} />;

  const parsed = z.uuid().safeParse(id);
  const detail = parsed.success ? await getConversation(context, parsed.data).catch((error: unknown) => {
    if (!(error instanceof ChatError) || error.status !== 404) throw error;
    return null;
  }) : null;
  if (detail) return <DiscoveryWorkspace key={id} {...shared} initial={detail} />;
  return (
    <AccountFrame title="Conversation unavailable">
      <p className="mt-3 text-muted-foreground">This chat is not available to your account.</p>
      <Link className="mt-6 inline-flex min-h-12 items-center rounded-xl bg-primary px-5 font-semibold text-primary-foreground hover:bg-primary-hover" href="/genie">Return to Genie</Link>
    </AccountFrame>
  );
}
