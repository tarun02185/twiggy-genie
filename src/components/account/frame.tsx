import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "cn";
import { Wordmark } from "../brand/brand";

/**
 * Account entry frame for sign-up, log-in, onboarding and simple status pages. Phones follow
 * the approved board: centred wordmark, illustration, heading, form. From 1024 px the
 * illustration sits on ivory beside a 400–440 px form column.
 */
export function AccountFrame({ title, children, wide = false, art, action }: {
  title: string;
  children: ReactNode;
  wide?: boolean;
  art?: ReactNode;
  /** Header control on the right, such as Sign out during onboarding. */
  action?: ReactNode;
}) {
  if (!art) {
    return (
      <div className="min-h-dvh bg-ivory">
        <header className="mx-auto flex w-full max-w-[720px] items-center justify-between gap-4 px-4 pt-5 sm:px-6">
          <Link href="/" className="rounded-lg" aria-label="Twiggy Genie home"><Wordmark stacked markClassName="size-12" className="[&>span:last-child]:text-[1.5rem]" /></Link>
          {action}
        </header>
        <main className={cn("mx-auto w-full px-4 pt-6 pb-12 sm:px-6", wide ? "max-w-[720px]" : "max-w-[480px]")}>
          <h1 className="font-display text-[2rem] leading-[1.1] sm:text-[2.5rem]">{title}</h1>
          {children}
        </main>
      </div>
    );
  }
  return (
    <div className="min-h-dvh bg-ivory lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(440px,520px)]">
      <header className="mx-auto flex w-full max-w-[480px] flex-col px-6 pt-6 lg:max-w-none lg:px-12 lg:py-10">
        <Link href="/" className="mx-auto w-fit rounded-lg lg:mx-0" aria-label="Twiggy Genie home"><Wordmark stacked /></Link>
        <div className="relative mx-auto mt-4 grid w-[78%] max-w-[300px] place-items-center lg:my-auto lg:w-full lg:max-w-[480px]">
          {art}
        </div>
        <p className="hidden max-w-md text-muted-foreground lg:block">Tell Genie what you’re craving and it finds dishes that fit. You review every order before it is placed.</p>
      </header>
      <main className="mx-auto flex w-full max-w-[480px] flex-col px-6 pb-10 lg:max-w-none lg:justify-center lg:border-l lg:border-border lg:bg-card lg:px-10 lg:pt-6">
        <div className="mx-auto w-full max-w-[440px]">
          <h1 className="mt-6 font-display text-[2.25rem] leading-[1.05] sm:text-[2.6rem] lg:mt-0">{title}</h1>
          {children}
        </div>
      </main>
    </div>
  );
}
