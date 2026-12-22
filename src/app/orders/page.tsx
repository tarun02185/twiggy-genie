import { and, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { listOrders } from "../../commerce/orders";
import { AccountFrame } from "../../components/account/frame";
import { OrderHistory } from "../../components/orders/order-history";
import { getDatabase } from "../../db/client";
import { profiles } from "../../db/schema";
import { accountEntry } from "../../lib/account-navigation";
import { readBrowserAccount } from "../../server/browser-account";

export const dynamic = "force-dynamic";

export default async function OrdersPage() {
  const account = await readBrowserAccount();
  if (!account) redirect(accountEntry("/login", "/orders"));
  if (!account.profile) redirect(accountEntry("/onboarding", "/orders"));
  const db = getDatabase();
  const [owner] = await db.select({ id: profiles.id }).from(profiles)
    .where(and(eq(profiles.kind, "web"), eq(profiles.authUserId, account.principal.authUserId)));
  if (!owner) redirect(accountEntry("/onboarding", "/orders"));
  return <AccountFrame title="Orders" wide><OrderHistory initial={await listOrders(db, owner.id)} /></AccountFrame>;
}
