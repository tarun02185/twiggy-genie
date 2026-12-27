import { redirect } from "next/navigation";
import { AuthForm } from "../../components/account/auth-form";
import { AccountFrame } from "../../components/account/frame";
import { Illustration } from "../../components/brand/dish-art";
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
    <AccountFrame title="Create account" art={
      <>
        <div aria-hidden="true" className="absolute inset-[-8%] rounded-[46%_54%_42%_58%/52%_44%_56%_48%] bg-[radial-gradient(ellipse_at_center,#fbd9c4_0%,#fde8da_45%,transparent_72%)]" />
        <Illustration name="tiffin" eager className="relative w-[78%]" />
      </>
    }>
      <AuthForm mode="signup" next={next} />
    </AccountFrame>
  );
}
