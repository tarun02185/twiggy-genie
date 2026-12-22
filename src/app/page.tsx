import { redirect } from "next/navigation";
import { configuredDatabaseUrl } from "../db/client";
import { readBrowserAccount } from "../server/browser-account";

export const dynamic = "force-dynamic";

export default async function Home() {
  if (configuredDatabaseUrl(process.env.DATABASE_URL)) {
    const account = await readBrowserAccount();
    if (!account) redirect("/login");
    redirect(account.profile ? "/genie" : "/onboarding");
  }

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-12">
      <section className="w-full max-w-md rounded-2xl border border-border bg-card p-8 text-card-foreground">
        <h1 className="text-[26px] leading-tight font-bold sm:text-[32px]">
          Twiggy <span className="text-primary">Genie</span>
        </h1>
        <p className="mt-3 text-muted-foreground">Ordering is coming soon.</p>
      </section>
    </main>
  );
}
