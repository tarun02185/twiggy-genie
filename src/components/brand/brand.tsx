import { cn } from "cn";

/** The tomato smiling bowl with curling steam and a sparkle. Decorative: pair it with the wordmark. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false" className={cn("shrink-0", className)}>
      <path d="M29 25c-5-3.5 3.5-7-.5-11.5C25.6 10.3 28 6.6 32 5" fill="none" stroke="#ff4925" strokeWidth="3.6" strokeLinecap="round" />
      <path d="M46 5.5l1.9 5.1 5.1 1.9-5.1 1.9L46 19.5l-1.9-5.1L39 12.5l5.1-1.9z" fill="#ff4925" />
      <path d="M6.5 30.5h51c0 14.6-11.4 26-25.5 26S6.5 45.1 6.5 30.5z" fill="#ff4925" />
      <path d="M6.5 30.5h51c-.2 2-.6 3.9-1.2 5.7H7.7c-.6-1.8-1-3.7-1.2-5.7z" fill="#d93a1c" />
      <rect x="4" y="27" width="56" height="5.5" rx="2.75" fill="#ff5a36" />
      <circle cx="24.5" cy="42" r="2.6" fill="#32152a" />
      <circle cx="39.5" cy="42" r="2.6" fill="#32152a" />
      <path d="M27 47.5c3.2 3 6.8 3 10 0" fill="none" stroke="#32152a" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="19.5" cy="46.5" r="2.4" fill="#ff8a6e" opacity=".7" />
      <circle cx="44.5" cy="46.5" r="2.4" fill="#ff8a6e" opacity=".7" />
    </svg>
  );
}

/** Bold sans wordmark. `stacked` puts Genie under Twiggy, as on the rail and account pages. */
export function Wordmark({ stacked = false, className, markClassName }: { stacked?: boolean; className?: string; markClassName?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-primary", className)}>
      <BrandMark className={cn(stacked ? "size-14" : "size-9", markClassName)} />
      <span className={cn("font-bold tracking-[-0.03em]", stacked ? "flex flex-col text-[1.7rem] leading-[0.92]" : "text-xl leading-none")}>
        <span>Twiggy</span>{" "}<span>Genie</span>
      </span>
    </span>
  );
}

/** A small curry-leaf sprig used as a quiet botanical detail on fallback art and empty states. */
export function LeafSprig({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false" className={className}>
      <path d="M8 42C18 30 28 20 42 8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M17 32c-6-1-9-5-9-9 5 0 9 3 9 9zm0 0c1-6 5-9 9-9 0 5-3 9-9 9z" fill="currentColor" opacity=".85" />
      <path d="M27 22c-6-1-9-5-9-9 5 0 9 3 9 9zm0 0c1-6 5-9 9-9 0 5-3 9-9 9z" fill="currentColor" opacity=".7" />
      <path d="M36 13c-4-1-6-4-6-7 4 0 6 2.5 6 7z" fill="currentColor" opacity=".6" />
    </svg>
  );
}
