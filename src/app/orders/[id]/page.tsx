import { and, eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { readOrderTitle } from "../../../commerce/orders";
import { PageShell } from "../../../components/account/page-shell";
import { OrderTracker } from "../../../components/orders/order-tracker";
import { getDatabase } from "../../../db/client";
import { profiles } from "../../../db/schema";
import { accountEntry } from "../../../lib/account-navigation";
import { readBrowserAccount } from "../../../server/browser-account";
import { browserOrderAction } from "../../../server/browser-orders";
import { trackingStreamEnabled } from "../../../server/order-events";
import { indiaDateTime } from "../../../lib/format";

export const dynamic = "force-dynamic";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const account = await readBrowserAccount();
  const next = `/orders/${id.data}`;
  if (!account) redirect(accountEntry("/login", next));
  if (!account.profile) redirect(accountEntry("/onboarding", next));
  const db = getDatabase();
  const [owner] = await db.select({ id: profiles.id }).from(profiles)
    .where(and(eq(profiles.kind, "web"), eq(profiles.authUserId, account.principal.authUserId)));
  if (!owner) notFound();
  const title = await readOrderTitle(db, owner.id, id.data);
  if (!title) notFound();
  const order = await browserOrderAction({ db, ownerId: owner.id, sessionId: account.principal.sessionId }, id.data, { action: "track" });
  return (
    <PageShell title={title} subtitle={`Placed ${indiaDateTime(order.placed_at)}`} back={{ href: "/orders", label: "Orders" }} width="narrow">
      <OrderTracker initial={order} live={trackingStreamEnabled()} />
    </PageShell>
  );
}
