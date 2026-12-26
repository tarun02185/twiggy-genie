import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "cn";
import { Wordmark } from "../brand/brand";

/**
 * Signed-in secondary pages (Profile, Orders, receipts, external review). A compact header
 * with a labelled way back, the wordmark and an optional action such as Sign out.
 */
export function PageShell({ title, subtitle, back, action, children, width = "default", titleAside }: {
  title: ReactNode;
  subtitle?: ReactNode;
  back?: { href: string; label: string };
  action?: ReactNode;
  children: ReactNode;
  width?: "default" | "narrow";
  titleAside?: ReactNode;
}) {
  return (
    <div className="min-h-dvh bg-ivory">
      <header className="sticky top-0 z-20 border-b border-border bg-ivory/95 backdrop-blur supports-[backdrop-filter]:bg-ivory/85">
        <div className={cn("mx-auto grid h-16 grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 sm:px-6", width === "narrow" ? "max-w-[640px]" : "max-w-[880px]")}>
          <div className="flex min-w-0 items-center">
            {back && (
              <Link href={back.href} className="inline-flex min-h-11 items-center gap-1 rounded-lg pr-2 text-base font-medium text-foreground hover:text-tomato-ink">
                <ChevronLeft aria-hidden="true" className="size-5" />{back.label}
              </Link>
            )}
          </div>
          <Link href="/genie" className="inline-flex min-h-11 items-center rounded-lg"><Wordmark markClassName="size-8" className="max-[390px]:gap-1 [&>span:last-child]:text-base sm:[&>span:last-child]:text-lg" /></Link>
          <div className="flex min-w-0 items-center justify-end max-[420px]:[&_button]:px-1 max-[420px]:[&_svg]:hidden">{action}</div>
        </div>
      </header>
      <main className={cn("mx-auto w-full px-4 pt-6 pb-16 sm:px-6", width === "narrow" ? "max-w-[640px]" : "max-w-[880px]")}>
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <h1 className="font-display text-[2rem] leading-[1.08] break-words sm:text-[2.5rem]">{title}</h1>
            {subtitle && <p className="mt-1 text-base text-muted-foreground">{subtitle}</p>}
          </div>
          {titleAside}
        </div>
        {children}
      </main>
    </div>
  );
}
