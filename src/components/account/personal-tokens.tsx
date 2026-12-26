"use client";

import { Copy, KeyRound, Laptop, Plug } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Illustration } from "../brand/dish-art";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";

type Token = { id: string; label: string; expires_at: string; revoked: boolean };
const expiry = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

export function PersonalTokens() {
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [label, setLabel] = useState("");
  const [secret, setSecret] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [revoke, setRevoke] = useState<Token | null>(null);
  const refresh = useCallback(async () => {
    try {
      const result = await fetch("/api/tokens", { cache: "no-store" });
      if (!result.ok) throw new Error();
      setTokens((await result.json() as { tokens: Token[] }).tokens);
    } catch {
      setNotice("Could not load your MCP connections.");
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || secret) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/tokens", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? "Could not create a token.");
      setSecret(result.token);
      setLabel("");
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not create a token.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    try {
      const response = await fetch(`/api/tokens/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error();
      setNotice("Connection revoked.");
      await refresh();
    } catch {
      setNotice("Could not revoke this connection.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-6 space-y-8" aria-labelledby="personal-tokens-heading">
      <div className="rounded-2xl border border-border bg-card p-5 sm:p-6">
        <Illustration name="connection" eager className="mx-auto w-44 sm:w-52" />
        <h2 id="personal-tokens-heading" className="mt-3 font-display text-[1.75rem] leading-tight sm:text-[2rem]">Connect an assistant</h2>
        <p className="mt-1 text-base">Use a personal token to connect an MCP client.</p>
        <p className="mt-1 text-sm text-muted-foreground">Add it as a bearer token for the Streamable HTTP endpoint at <code className="rounded bg-stone px-1.5 py-0.5 text-foreground">/mcp</code>.</p>
        <form className="mt-5 space-y-3" onSubmit={create}>
          <label htmlFor="connection-label" className="sr-only">Connection label</label>
          <Input id="connection-label" placeholder="Connection label" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={40} required />
          <Button className="w-full" size="lg" disabled={busy || !label.trim() || Boolean(secret)}>Generate token</Button>
          <p className="text-center text-sm text-muted-foreground">Copy once. Expires in 30 days.</p>
        </form>
        {secret && <section aria-labelledby="new-token-heading" className="mt-5 space-y-3 rounded-xl border-2 border-dashed border-tomato-ink/50 bg-blush p-4">
          <h3 id="new-token-heading" className="flex items-center gap-2 text-base font-semibold"><KeyRound aria-hidden="true" className="size-5 text-tomato-ink" />Your new token</h3>
          <label className="block text-sm font-semibold">New token
            <Input readOnly value={secret} onFocus={(event) => event.target.select()} className="mt-1 font-mono text-sm" />
          </label>
          <p className="text-sm">Copy this token now. It is shown once. Select it to copy manually if needed.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={async () => {
              try { await navigator.clipboard.writeText(secret); setNotice("Token copied."); }
              catch { setNotice("Select the token to copy it."); }
            }}><Copy aria-hidden="true" />Copy</Button>
            <Button onClick={() => { setSecret(""); setNotice(""); }}>Done</Button>
          </div>
        </section>}
        {notice && <p role="status" className="mt-3 text-sm">{notice}</p>}
      </div>
      <div>
        <h2 className="font-display text-[1.75rem] leading-tight">Your connections</h2>
        {tokens === null ? (
          <ul aria-label="Loading connections" className="mt-3 space-y-3" aria-busy="true">
            {[0, 1].map((row) => <li key={row} className="h-16 animate-pulse rounded-xl bg-stone" />)}
          </ul>
        ) : !tokens.length ? (
          <p className="mt-3 text-muted-foreground">No connections yet. Generate a token to connect your first assistant.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">{tokens.map((token) => (
            <li key={token.id} className="flex items-center gap-4 py-4">
              {token.revoked ? <Laptop aria-hidden="true" className="size-7 shrink-0 text-muted-foreground" /> : <Plug aria-hidden="true" className="size-7 shrink-0" />}
              <div className="min-w-0 flex-1">
                <p className="truncate text-lg font-semibold">{token.label}</p>
                <p className="text-sm text-muted-foreground">{token.revoked ? "Revoked" : `Expires ${expiry.format(new Date(token.expires_at))}`}</p>
              </div>
              {!token.revoked && <Button variant="destructive" disabled={busy} onClick={() => setRevoke(token)}>Revoke</Button>}
            </li>
          ))}</ul>
        )}
      </div>
      <AlertDialog open={revoke !== null} onOpenChange={(open) => { if (!open) setRevoke(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {revoke?.label}?</AlertDialogTitle>
            <AlertDialogDescription>This client will lose access and its pending reviews will close.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep connection</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { if (revoke) void remove(revoke.id); }}>Revoke token</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
