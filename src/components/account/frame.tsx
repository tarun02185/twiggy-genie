import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "cn";
import { Wordmark } from "../brand/brand";
import { Illustration } from "../brand/dish-art";

type Art = "tiffin" | "dosa";
const wash: Record<Art, string> = {
  tiffin: "bg-[radial-gradient(ellipse_at_center,#fbd9c4_0%,#fde8da_45%,transparent_72%)]",
  dosa: "bg-[radial-gradient(ellipse_at_center,#f9dc8f_0%,#fcebbd_45%,transparent_72%)]",
};

function Artwork({ art, className }: { art: Art; className?: string }) {
  return (
    <div className={cn("relative grid place-items-center", className)}>
      <div aria-hidden="true" className={cn("absolute inset-[-8%] rounded-[46%_54%_42%_58%/52%_44%_56%_48%]", wash[art])} />
      <Illustration name={art === "tiffin" ? "tiffin" : "mysore-masala-dosa"} eager className="relative w-[78%]" />
    </div>
  );
}

/**
 * Account entry frame for sign-up, log-in, onboarding and simple status pages. Phones follow
 * the approved board: centred wordmark, illustration, heading, form. From 1024 px the
 * illustration sits on ivory beside a 400–440 px form column.
 */
export function AccountFrame({ title, children, wide = false, art, action }: {
  title: string;
  children: ReactNode;
  wide?: boolean;
  art?: Art;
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
      <div className="hidden lg:flex lg:flex-col lg:px-12 lg:py-10">
        <Link href="/" className="w-fit rounded-lg" aria-label="Twiggy Genie home"><Wordmark stacked /></Link>
        <Artwork art={art} className="mx-auto my-auto w-full max-w-[480px]" />
        <p className="max-w-md text-muted-foreground">Tell Genie what you’re craving and it finds dishes that fit. You review every order before it is placed.</p>
      </div>
      <main className="mx-auto flex w-full max-w-[480px] flex-col px-6 pt-6 pb-10 lg:max-w-none lg:justify-center lg:border-l lg:border-border lg:bg-card lg:px-10">
        <Link href="/" className="mx-auto rounded-lg lg:hidden" aria-label="Twiggy Genie home"><Wordmark stacked markClassName="size-14" /></Link>
        <Artwork art={art} className="mx-auto mt-4 w-[78%] max-w-[300px] lg:hidden" />
        <div className="mx-auto w-full max-w-[440px]">
          <h1 className="mt-6 font-display text-[2.25rem] leading-[1.05] sm:text-[2.6rem] lg:mt-0">{title}</h1>
          {children}
        </div>
      </main>
    </div>
  );
}
