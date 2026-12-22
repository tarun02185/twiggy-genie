import { z } from "zod";

export function safeAccountReturn(value: unknown): string | null {
  if (value === "/profile" || value === "/genie" || value === "/orders") return value;
  if (typeof value === "string" && value.startsWith("/genie/") && z.uuid().safeParse(value.slice(7)).success) return value;
  if (typeof value === "string" && value.startsWith("/review/") && z.uuid().safeParse(value.slice(8)).success) return value;
  if (typeof value === "string" && value.startsWith("/orders/") && z.uuid().safeParse(value.slice(8)).success) return value;
  return null;
}

export function accountEntry(path: "/login" | "/signup" | "/onboarding", next: string | null): string {
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}
