import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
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
  const { conversations } = await listConversations(context);
  if (!id && conversations[0]) redirect(`/genie/${conversations[0].id}`);
  const profile = { city: account.profile.city, diet: account.profile.diet, allergens: account.profile.allergens, budget: account.profile.budget };
  const settings = recommendationSettings();
  // Welcome suggestions open an empty chat only when a recommendation feature is on.
  const welcome = settings.memory || settings.time;
  if (!id) return <DiscoveryWorkspace profile={profile} initial={null} threads={conversations} welcome={welcome} liveTracking={trackingStreamEnabled()} voice={voiceEnabled()} />;

  const parsed = z.uuid().safeParse(id);
  const detail = parsed.success ? await getConversation(context, parsed.data).catch((error: unknown) => {
    if (!(error instanceof ChatError) || error.status !== 404) throw error;
    return null;
  }) : null;
  if (detail) return <DiscoveryWorkspace key={id} profile={profile} initial={detail} threads={conversations} welcome={welcome} liveTracking={trackingStreamEnabled()} voice={voiceEnabled()} />;
  return (
    <AccountFrame title="Conversation unavailable">
      <Link className="mt-4 inline-flex min-h-11 items-center text-primary underline" href="/genie">Return to Genie</Link>
    </AccountFrame>
  );
}
