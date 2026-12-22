import Link from "next/link";
import { redirect } from "next/navigation";
import { AccountFrame } from "../../components/account/frame";
import { SignOut } from "../../components/account/sign-out";
import { readBrowserAccount } from "../../server/browser-account";

export const dynamic = "force-dynamic";

export default async function GeniePage() {
  const account = await readBrowserAccount();
  if (!account) redirect("/login?next=%2Fgenie");
  if (!account.profile) redirect("/onboarding?next=%2Fgenie");

  return (
    <AccountFrame title="Genie" wide>
      <p className="mt-3 text-muted-foreground">{account.profile.city}</p>
      <p className="mt-3 text-muted-foreground">Ordering is coming soon.</p>
      <div className="mt-6 flex flex-wrap items-center gap-4">
        <Link href="/profile" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Profile</Link>
        <SignOut />
      </div>
    </AccountFrame>
  );
}
