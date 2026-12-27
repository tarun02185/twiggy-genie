import { redirect } from "next/navigation";
import { AuthForm } from "../../components/account/auth-form";
import { AccountFrame } from "../../components/account/frame";
import { accountEntry, safeAccountReturn } from "../../lib/account-navigation";
import { readBrowserAccount } from "../../server/browser-account";
import { LoginSlideshow } from "./login-slideshow";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const next = safeAccountReturn((await searchParams).next);
  const account = await readBrowserAccount();
  if (account) redirect(account.profile ? next ?? "/genie" : accountEntry("/onboarding", next));

  return (
    <AccountFrame title="Welcome back" art={<LoginSlideshow />}>
      <AuthForm mode="login" next={next} />
    </AccountFrame>
  );
}
