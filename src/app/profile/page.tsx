import Link from "next/link";
import { redirect } from "next/navigation";
import { AccountFrame } from "../../components/account/frame";
import { ProfileForm } from "../../components/account/profile-form";
import { PersonalTokens } from "../../components/account/personal-tokens";
import { SignOut } from "../../components/account/sign-out";
import { readBrowserAccount } from "../../server/browser-account";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const account = await readBrowserAccount();
  if (!account) redirect("/login?next=%2Fprofile");
  if (!account.profile) redirect("/onboarding?next=%2Fprofile");

  return (
    <AccountFrame title="Profile" wide>
      <ProfileForm initial={account.profile} next={null} />
      <PersonalTokens />
      <div className="mt-4 flex flex-wrap items-center gap-4">
        <Link href="/genie" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">
          Back to Genie
        </Link>
        <SignOut />
      </div>
    </AccountFrame>
  );
}
