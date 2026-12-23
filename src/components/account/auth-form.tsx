"use client";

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
  const action = signingUp ? "Sign up" : "Log in";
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
    <div className="mt-5 space-y-4">
      <p role="alert">We couldn’t confirm your session. Continue to check again. If asked, log in with the email and password you just used.</p>
      <a className="font-semibold text-primary underline" href={accountEntry("/onboarding", next)}>Continue</a>
    </div>
  );

  return (
    <>
      <form className="mt-5 space-y-4" onSubmit={submit} onChange={() => setError("")}>
        {signingUp && (
          <div>
            <label className="mb-1 block text-sm font-semibold" htmlFor="account-name">Name</label>
            <Input className="h-11" id="account-name" disabled={!hydrated || busy} autoComplete="name" maxLength={120} required value={name} onChange={(event) => setName(event.target.value)} />
          </div>
        )}
        <div>
          <label className="mb-1 block text-sm font-semibold" htmlFor="account-email">Email</label>
          <Input className="h-11" id="account-email" disabled={!hydrated || busy} type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
        </div>
        <div>
          <label className="mb-1 block text-sm font-semibold" htmlFor="account-password">Password</label>
          <div className="flex gap-2">
            <Input
              className="h-11"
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
            <Button className="h-11" type="button" variant="outline" aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>
              {showPassword ? "Hide" : "Show"}
            </Button>
          </div>
          {signingUp && <p className="mt-1 text-sm text-muted-foreground" id="password-hint">Use 8 to 128 characters.</p>}
        </div>
        {error && <p role="alert" tabIndex={-1} ref={focusNewError} className="text-sm text-destructive">{error}</p>}
        <Button className="h-11 w-full" type="submit" disabled={busy || !input.success}>
          {busy ? "Please wait…" : action}
        </Button>
      </form>
      <p className="mt-4 text-sm text-muted-foreground">
        {signingUp ? "Already have an account? " : "New to Twiggy Genie? "}
        <Link className="font-semibold text-primary underline" href={accountEntry(signingUp ? "/login" : "/signup", next)}>
          {signingUp ? "Log in" : "Sign up"}
        </Link>
      </p>
    </>
  );
}
