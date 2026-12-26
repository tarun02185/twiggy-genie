"use client";

import { useCallback, useSyncExternalStore } from "react";

/** True while the media query matches. Server rendering and hydration use `fallback`. */
export function useMediaQuery(query: string, fallback = false) {
  const subscribe = useCallback((notify: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener("change", notify);
    return () => list.removeEventListener("change", notify);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => fallback);
}

/** Breakpoints shared with the Tailwind classes used by the Genie shell. */
export const wide = "(min-width: 1280px)";
export const large = "(min-width: 1024px)";
export const medium = "(min-width: 768px)";
