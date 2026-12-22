import { redirect } from "next/navigation";
import { AccountFrame } from "../../components/account/frame";
import { ProfileForm } from "../../components/account/profile-form";
import { SignOut } from "../../components/account/sign-out";
import { accountEntry, safeAccountReturn } from "../../lib/account-navigation";
import { readBrowserAccount } from "../../server/browser-account";

export const dynamic = "force-dynamic";

export default async function OnboardingPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const next = safeAccountReturn((await searchParams).next);
  const account = await readBrowserAccount();
  if (!account) redirect(accountEntry("/login", next));
  if (account.profile) redirect(next ?? "/profile");

  return (
    <AccountFrame title="Set up your profile" wide>
      <ProfileForm initial={null} next={next} />
      <div className="mt-6"><SignOut /></div>
    </AccountFrame>
  );
}
