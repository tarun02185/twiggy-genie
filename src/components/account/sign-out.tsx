"use client";

import { useState } from "react";
import { authClient } from "../../lib/auth-client";
import { Button } from "../ui/button";

export function SignOut() {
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
    <div>
      <Button className="h-11" variant="outline" disabled={busy} onClick={signOut}>
        {busy ? "Signing out…" : "Sign out"}
      </Button>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">Could not sign out. Try again.</p>}
    </div>
  );
}
