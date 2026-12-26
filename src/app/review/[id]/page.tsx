import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageShell } from "../../../components/account/page-shell";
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
  return (
    <PageShell title="Order request" back={{ href: "/genie", label: "Genie" }} width="narrow">
      <div className="mt-5"><ReviewCard id={id.data} /></div>
    </PageShell>
  );
}
