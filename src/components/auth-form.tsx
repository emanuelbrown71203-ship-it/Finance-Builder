"use client";

import { startAuthentication } from "@simplewebauthn/browser";
import { Fingerprint } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { APP_NAME } from "@/lib/config";
import { Logo } from "./shell";
import { Button, ErrorNote, Field, Input } from "./ui";

/** `open`: whether new accounts can be made (an invite code is set). Closed, sign-up shows a note instead of a form. */
export function AuthForm({ mode, open = true }: { mode: "login" | "signup"; open?: boolean }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A partner invite rides in the link after # (never sent to a server log): whose it is, once checked.
  const [invite, setInvite] = useState<{ token: string; from: string } | "bad" | null>(null);
  const [joined, setJoined] = useState(false);

  useEffect(() => {
    if (mode !== "signup") return;
    const token = /invite=([A-Za-z0-9_-]{20,200})/.exec(window.location.hash)?.[1];
    if (!token) return;
    window.history.replaceState(null, "", window.location.pathname);
    fetch("/api/invites/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) })
      .then((r) => r.json())
      .then((d: { valid?: boolean; from?: string }) => setInvite(d.valid && d.from ? { token, from: d.from } : "bad"))
      .catch(() => setInvite("bad"));
  }, [mode]);
  const invited = invite && invite !== "bad" ? invite : null;

  // Already signed in (or the app is showing sample data): go straight in.
  useEffect(() => {
    fetch("/api/me")
      .then(async (response) => {
        await response.text();
        if (response.ok) window.location.replace("/");
      })
      .catch(() => {});
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = mode === "login" ? { email, password } : invited ? { name, email, password, invite: invited.token } : { name, email, password, code };
      const response = await fetch(`/api/auth/${mode}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data.error ?? "Something went wrong. Try again.");
        setBusy(false);
        return;
      }
      // Joined with an invite: one question first, whether the inviter may see theirs too.
      if (invited) {
        setJoined(true);
        setBusy(false);
        return;
      }
      // A full page load so every screen starts from the new session.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/");
    } catch {
      setError("Couldn’t reach the server. Check your connection and try again.");
      setBusy(false);
    }
  };

  /** After joining: let the inviter see this Passbook too (look only), or not for now. Then in. */
  const finishJoin = async (share: boolean) => {
    setBusy(true);
    if (share) await fetch("/api/partner", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ sharing: true }) }).catch(() => {});
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/");
  };

  const passkey = async () => {
    setBusy(true);
    setError(null);
    try {
      const options = await fetch("/api/auth/passkey/login-options", { method: "POST" });
      if (!options.ok) throw new Error((await options.json().catch(() => ({}))).error ?? "Couldn’t start. Try again.");
      const response = await startAuthentication({ optionsJSON: await options.json() });
      const done = await fetch("/api/auth/passkey/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(response) });
      if (!done.ok) throw new Error((await done.json().catch(() => ({}))).error ?? "That didn’t work. Try again.");
      // A full page load so every screen starts from the new session.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/");
    } catch (e) {
      // Closing the Face ID prompt just goes back to the form.
      if (!(e instanceof Error && e.name === "NotAllowedError")) setError(e instanceof Error ? e.message : "That didn’t work. Try again.");
      setBusy(false);
    }
  };

  const signup = mode === "signup";
  if (joined && invited) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-12">
        <div className="mb-8 flex items-center gap-2.5">
          <Logo size={32} />
          <span className="display text-title">{APP_NAME}</span>
        </div>
        <h1 className="display text-headline">You’re in</h1>
        <p className="mt-2 text-ink-2">You can see {invited.from}’s Passbook, look only. Let {invited.from} see yours too? Look only, and you can switch it off any time in Settings.</p>
        <div className="mt-6 flex flex-col gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void finishJoin(true)}>
            Yes, let {invited.from} see mine
          </Button>
          <Button disabled={busy} onClick={() => void finishJoin(false)}>
            Not now
          </Button>
        </div>
      </main>
    );
  }
  if (signup && !open && !invited) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-12">
        <div className="mb-8 flex items-center gap-2.5">
          <Logo size={32} />
          <span className="display text-title">{APP_NAME}</span>
        </div>
        <h1 className="display text-headline">{invite === "bad" ? "This invite can’t be used" : "New accounts are closed"}</h1>
        <p className="mt-2 text-ink-2">{invite === "bad" ? "It may have been used already, cancelled, or be more than a day old. Ask for a new one." : "Passbook is one household’s app, by invitation only."}</p>
        <p className="mt-5 text-small text-ink-2">
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-accent-text hover:underline">
            Sign in
          </Link>
        </p>
      </main>
    );
  }
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-12">
      <div className="mb-8 flex items-center gap-2.5">
        <Logo size={32} />
        <span className="display text-title">{APP_NAME}</span>
      </div>
      <h1 className="display text-headline">{invited ? `${invited.from} invited you` : signup ? "Create your account" : "Sign in"}</h1>
      <p className="mt-2 text-ink-2">{invited ? `Make your own sign-in. You’ll have your own Passbook, and you’ll be able to see ${invited.from}’s, look only.` : signup ? "Then link a bank and your money shows up in about a minute." : "Pick up where your money left off."}</p>

      {!signup && (
        <Button className="mt-8 w-full" variant="primary" onClick={passkey} disabled={busy}>
          <Fingerprint size={19} /> Sign in with Face ID or fingerprint
        </Button>
      )}
      {!signup && <p className="mt-4 text-center text-small text-ink-3">or use your password</p>}

      <form onSubmit={submit} className={`${signup ? "mt-8" : "mt-4"} flex flex-col gap-4 edge rounded-sheet bg-sheet p-6 shadow-card`}>
        {signup && !invited && (
          <Field label="Invite code" hint="Passbook is by invitation. The code came from whoever set it up.">
            {(id) => <Input id={id} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={100} />}
          </Field>
        )}
        {signup && <Field label="First name">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" required maxLength={80} />}</Field>}
        <Field label="Email">{(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />}</Field>
        <Field label="Password" hint={signup ? "At least 10 characters." : undefined}>
          {(id) => <Input id={id} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={signup ? "new-password" : "current-password"} required minLength={signup ? 10 : undefined} />}
        </Field>
        {error && <ErrorNote message={error} />}
        <Button variant={signup ? "primary" : "quiet"} type="submit" disabled={busy}>
          {signup ? "Create account" : "Sign in"}
        </Button>
      </form>

      {(signup || open) && (
        <p className="mt-5 text-small text-ink-2">
          {signup ? "Already have an account? " : "New here? "}
          <Link href={signup ? "/login" : "/signup"} className="font-medium text-accent-text hover:underline">
            {signup ? "Sign in" : "Create an account"}
          </Link>
        </p>
      )}
    </main>
  );
}
