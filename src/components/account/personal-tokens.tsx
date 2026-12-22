"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";

type Token = { id: string; label: string; expires_at: string; revoked: boolean };

export function PersonalTokens() {
  const [tokens, setTokens] = useState<Token[]>([]);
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
    <section className="mt-8 space-y-3 border-t border-border pt-5" aria-labelledby="personal-tokens-heading">
      <h2 id="personal-tokens-heading" className="text-lg font-bold">Personal MCP connections</h2>
      <p className="text-sm text-muted-foreground">Use a personal bearer with the Streamable HTTP endpoint at <code>/mcp</code>. Tokens expire after 30 days.</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={create}>
        <label className="min-w-48 flex-1 text-sm">Connection label
          <Input className="mt-1 min-h-11" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={40} required />
        </label>
        <Button className="min-h-11" disabled={busy || !label.trim() || Boolean(secret)}>Generate token</Button>
      </form>
      {secret && <div className="space-y-2 rounded-lg border border-border p-3">
        <label className="text-sm font-semibold">New token
          <Input readOnly value={secret} onFocus={(event) => event.target.select()} />
        </label>
        <p className="text-sm">Copy this token now. It is shown once.</p>
        <div className="flex gap-2">
          <Button variant="outline" className="min-h-11" onClick={async () => {
            try { await navigator.clipboard.writeText(secret); setNotice("Token copied."); }
            catch { setNotice("Select the token to copy it."); }
          }}>Copy</Button>
          <Button className="min-h-11" onClick={() => { setSecret(""); setNotice(""); }}>Done</Button>
        </div>
      </div>}
      <ul className="space-y-2">{tokens.map((token) => (
        <li key={token.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2 text-sm">
          <span>{token.label} · {token.revoked ? "Revoked" : `Expires ${new Date(token.expires_at).toLocaleDateString()}`}</span>
          <Button className="min-h-11" variant="outline" disabled={token.revoked || busy} onClick={() => setRevoke(token)}>Revoke</Button>
        </li>
      ))}</ul>
      {notice && <p role="status" className="text-sm">{notice}</p>}
      <AlertDialog open={revoke !== null} onOpenChange={(open) => { if (!open) setRevoke(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {revoke?.label}?</AlertDialogTitle>
            <AlertDialogDescription>This client will lose access and its pending reviews will close.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep connection</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (revoke) void remove(revoke.id); }}>Revoke token</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
