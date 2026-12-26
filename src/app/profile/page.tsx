import { redirect } from "next/navigation";
import { PageShell } from "../../components/account/page-shell";
import { ProfileTabs } from "../../components/account/profile-tabs";
import { SignOut } from "../../components/account/sign-out";
import { readBrowserAccount } from "../../server/browser-account";

export const dynamic = "force-dynamic";

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const account = await readBrowserAccount();
  if (!account) redirect("/login?next=%2Fprofile");
  if (!account.profile) redirect("/onboarding?next=%2Fprofile");
  const tab = (await searchParams).tab === "connections" ? "connections" : "preferences";

  return (
    <PageShell title="Profile" back={{ href: "/genie", label: "Genie" }} action={<SignOut />} width="narrow">
      <ProfileTabs profile={account.profile} tab={tab} />
    </PageShell>
  );
}
