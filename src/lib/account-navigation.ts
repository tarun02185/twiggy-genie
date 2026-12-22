export function safeAccountReturn(value: unknown): "/profile" | "/genie" | null {
  return value === "/profile" || value === "/genie" ? value : null;
}

export function accountEntry(path: "/login" | "/signup" | "/onboarding", next: string | null): string {
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}
