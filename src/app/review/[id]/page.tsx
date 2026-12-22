import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { AccountFrame } from "../../../components/account/frame";
import { ReviewCard } from "../../../components/checkout/review-card";
import { accountEntry } from "../../../lib/account-navigation";
import { readBrowserAccount } from "../../../server/browser-account";

export const dynamic = "force-dynamic";

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const account = await readBrowserAccount();
  const next = `/review/${id.data}`;
  if (!account) redirect(accountEntry("/login", next));
  if (!account.profile) redirect(accountEntry("/onboarding", next));
  return <AccountFrame title="Review order" wide><ReviewCard id={id.data} /></AccountFrame>;
}
