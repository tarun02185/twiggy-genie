import { redirect } from "next/navigation";
import { AuthForm } from "../../components/account/auth-form";
import { AccountFrame } from "../../components/account/frame";
import { accountEntry, safeAccountReturn } from "../../lib/account-navigation";
import { readBrowserAccount } from "../../server/browser-account";

export const dynamic = "force-dynamic";

export default async function SignupPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const next = safeAccountReturn((await searchParams).next);
  const account = await readBrowserAccount();
  if (account) redirect(account.profile ? next ?? "/genie" : accountEntry("/onboarding", next));

  return (
    <AccountFrame title="Create account" art="tiffin">
      <AuthForm mode="signup" next={next} />
    </AccountFrame>
  );
}
