"use client";

import { LogOut } from "lucide-react";
import { useState } from "react";
import { cn } from "cn";
import { authClient } from "../../lib/auth-client";
import { Button } from "../ui/button";

export function SignOut({ variant = "ghost", className }: { variant?: "ghost" | "outline"; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function signOut() {
    setBusy(true);
    setError(false);
    try {
      const result = await authClient.signOut();
      if (result.error) {
        setError(true);
        return;
      }
      window.location.replace("/login");
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={cn("relative", className)}>
      <Button className="h-11 px-3" variant={variant} disabled={busy} onClick={signOut}>
        <LogOut aria-hidden="true" />{busy ? "Signing out…" : "Sign out"}
      </Button>
      {error && <p role="alert" className="absolute right-0 top-full z-10 mt-1 w-max max-w-[16rem] rounded-lg bg-danger-surface px-3 py-2 text-sm text-danger">Could not sign out. Try again.</p>}
    </div>
  );
}
