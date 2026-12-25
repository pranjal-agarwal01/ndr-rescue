"use client";
import { useState, type FormEvent } from "react";
import { api } from "@/lib/client";

export default function LoginPage() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api("/api/ops/login", { body: { email: form.get("email"), password: form.get("password") } });
      window.location.href = "/ops";
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not sign in.");
      setBusy(false);
    }
  }

  return (
    <main className="center">
      <form className="card-form" onSubmit={signIn}>
        <h1>Sign in to the NDR desk</h1>
        <label className="field">
          <span>Email</span>
          <input className="input" name="email" type="email" autoComplete="username" spellCheck={false} required defaultValue="ritu@dellivery.example" />
        </label>
        <label className="field">
          <span>Password</span>
          <input className="input" name="password" type="password" autoComplete="current-password" required />
        </label>
        {error ? <p className="error" role="alert">{error}</p> : null}
        <button className="btn btn-primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <p className="small muted">This is a pilot with test data. Test logins are listed in the README of the repository.</p>
      </form>
    </main>
  );
}
