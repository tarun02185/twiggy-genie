"use client";

import { ArrowRight, Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { signInInput, signUpInput } from "../../contracts/identity";
import { accountEntry } from "../../lib/account-navigation";
import { authClient } from "../../lib/auth-client";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

// The server renders a disabled form until React can capture credential edits.
const subscribe = () => () => {};

function focusNewError(node: HTMLParagraphElement | null) {
  node?.focus();
}

export function AuthForm({ mode, next }: { mode: "login" | "signup"; next: string | null }) {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  const signingUp = mode === "signup";
  const action = signingUp ? "Create account" : "Log in";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recoverSignup, setRecoverSignup] = useState(false);

  const input = signingUp
    ? signUpInput.safeParse({ name, email, password })
    : signInInput.safeParse({ email, password });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !input.success) return;
    setBusy(true);
    setError("");

    try {
      const result = signingUp
        ? await authClient.signUp.email({ name: name.trim(), email: input.data.email, password })
        : await authClient.signIn.email(input.data);
      if (result.error) {
        if (signingUp && result.error.status >= 500) {
          setPassword("");
          setRecoverSignup(true);
          return;
        }
        setError(result.error.message ?? "The account request could not be completed.");
        setBusy(false);
        return;
      }

      setPassword("");
      if (signingUp) {
        const current = await authClient.getSession({ fetchOptions: { cache: "no-store" } });
        if (!result.data?.user.id || current.data?.user.id !== result.data.user.id) {
          setRecoverSignup(true);
          return;
        }
      }
      window.location.replace(signingUp ? accountEntry("/onboarding", next) : next ?? "/");
    } catch {
      if (signingUp) {
        setPassword("");
        setRecoverSignup(true);
        return;
      }
      setError("Could not reach Twiggy Genie. Try again.");
      setBusy(false);
    }
  }

  if (recoverSignup) return (
    <div className="mt-6 space-y-4 rounded-2xl border border-border bg-card p-5">
      <p role="alert">We couldn’t confirm your session. Continue to check again. If asked, log in with the email and password you just used.</p>
      <a className="inline-flex min-h-11 items-center gap-2 font-semibold text-tomato-ink underline decoration-2 underline-offset-4" href={accountEntry("/onboarding", next)}>Continue<ArrowRight aria-hidden="true" className="size-4" /></a>
    </div>
  );

  const label = "mb-1.5 block text-base font-semibold";
  return (
    <>
      <form className="mt-6 space-y-5" onSubmit={submit} onChange={() => setError("")}>
        {signingUp && (
          <div>
            <label className={label} htmlFor="account-name">Name</label>
            <Input id="account-name" disabled={!hydrated || busy} autoComplete="name" maxLength={120} required value={name} onChange={(event) => setName(event.target.value)} />
          </div>
        )}
        <div>
          <label className={label} htmlFor="account-email">Email</label>
          <Input id="account-email" disabled={!hydrated || busy} type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
        </div>
        <div>
          <label className={label} htmlFor="account-password">Password</label>
          <div className="relative">
            <Input
              className="pr-14"
              id="account-password"
              disabled={!hydrated || busy}
              type={showPassword ? "text" : "password"}
              autoComplete={signingUp ? "new-password" : "current-password"}
              minLength={8}
              maxLength={128}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-describedby={signingUp ? "password-hint" : undefined}
            />
            <Button className="absolute top-0.5 right-0.5 size-11" size="icon" type="button" variant="ghost" aria-pressed={showPassword}
              aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(!showPassword)}>
              {showPassword ? <EyeOff aria-hidden="true" className="size-5" /> : <Eye aria-hidden="true" className="size-5" />}
            </Button>
          </div>
          {signingUp && <p className="mt-1.5 text-sm text-muted-foreground" id="password-hint">8–128 characters</p>}
        </div>
        {error && <p role="alert" tabIndex={-1} ref={focusNewError} className="rounded-xl bg-danger-surface px-4 py-3 text-sm text-danger">{error}</p>}
        <Button className="w-full" size="lg" type="submit" disabled={busy || !input.success}>
          {busy ? "Please wait…" : <>{action}<ArrowRight aria-hidden="true" /></>}
        </Button>
      </form>
      <p className="mt-5 text-center text-base text-foreground">
        {signingUp ? "Already registered? " : "New here? "}
        <Link className="font-semibold text-tomato-ink underline decoration-2 underline-offset-4 hover:decoration-tomato" href={accountEntry(signingUp ? "/login" : "/signup", next)}>
          {signingUp ? "Log in" : "Create account"}
        </Link>
      </p>
    </>
  );
}
