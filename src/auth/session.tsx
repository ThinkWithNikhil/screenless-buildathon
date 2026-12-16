"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { LockKeyhole, UserRound } from "lucide-react";
import css from "./session.module.css";

type View = "active" | "checking" | "locked";
type SignOut = "idle" | "pending" | "failed";
const Account = createContext<{ email: string; state: SignOut; signOut(): void } | null>(null);
const signOutKey = (owner: string) => "screenless:sign-out:" + owner;

function denied(response: Response) {
  return response.status === 401 || response.status === 403 || response.type === "opaqueredirect";
}

export async function endSession(owner: string) {
  try {
    const response = await fetch("/api/auth/sign-out", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Screenless-Owner": owner },
      body: "{}", cache: "no-store", credentials: "same-origin", redirect: "manual", signal: AbortSignal.timeout(15000),
    });
    if (denied(response)) return "stale";
    if (!response.ok || (response.status !== 204 && (await response.json()).success !== true)) return "failed";
  } catch {
    return "failed";
  }
  // Notify other tabs without erasing this owner's local library or preferences.
  try { localStorage.setItem(signOutKey(owner), crypto.randomUUID()); } catch { /* Focus also checks the session. */ }
  return "signed-out";
}

export function watchSession(owner: string, expiresAt: number, show: (view: View) => void) {
  const events = new AbortController();
  const { signal } = events;
  let timer: ReturnType<typeof setTimeout>;
  let pending: AbortController | undefined;
  let suspended = false;

  function stop() {
    events.abort();
    clearTimeout(timer);
    pending?.abort();
  }
  function lock() {
    stop();
    show("locked");
  }
  function schedule() {
    const remaining = expiresAt - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return lock();
    timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
  }
  async function check(restoring = false) {
    if (Date.now() >= expiresAt) return lock();
    if (pending || (!restoring && (suspended || document.hidden))) return;
    const request = new AbortController();
    pending = request;
    try {
      const response = await fetch("/api/health", {
        headers: { "X-Screenless-Owner": owner }, cache: "no-store", credentials: "same-origin", redirect: "manual",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
      });
      if (request.signal.aborted) return;
      if (denied(response) || Date.now() >= expiresAt) return lock();
      if (restoring) {
        if (!response.ok || (await response.json()).ok !== true) return lock();
        if (!request.signal.aborted) show("active");
      }
    } catch {
      // Keep an open workspace usable offline. A cached page must revalidate first.
      if (restoring && !request.signal.aborted) lock();
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  window.addEventListener("focus", () => void check(), { signal });
  document.addEventListener("visibilitychange", () => void check(), { signal });
  window.addEventListener("storage", event => {
    if (event.key === signOutKey(owner) && event.newValue) lock();
  }, { signal });
  window.addEventListener("pagehide", event => {
    if (!event.persisted) return;
    pending?.abort();
    pending = undefined;
    suspended = true;
    // Keep account data and open dialogs out of the back/forward cache snapshot.
    flushSync(() => show("checking"));
  }, { signal });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    suspended = false;
    void check(true);
  }, { signal });
  schedule();
  return stop;
}

export function CustomerSession({ owner, email, expiresAt, children }: {
  owner: string; email: string; expiresAt: number; children: ReactNode;
}) {
  const [view, show] = useState<View>("active");
  const [state, setState] = useState<SignOut>("idle");
  const locked = view === "locked";
  useEffect(() => {
    if (!locked) return watchSession(owner, expiresAt, show);
  }, [owner, expiresAt, locked]);

  async function signOut() {
    if (state === "pending") return;
    setState("pending");
    const result = await endSession(owner);
    if (result === "failed") return setState("failed");
    show("locked");
    if (result === "signed-out") window.location.replace("/");
  }

  if (view !== "active") return <div className="sl" data-theme="dark" data-state="idle">
    <main className={`sl-display ${css.locked}`}>
      <div className="sl-sky" aria-hidden/>
      <div role="status">
        <LockKeyhole size={24} aria-hidden/>
        <h1>{locked ? "Screenless is locked" : "Checking your session…"}</h1>
        {locked && <button className="sl-action" type="button" onClick={() => window.location.replace("/")}>Sign in again</button>}
      </div>
    </main>
    <footer className="sl-rail"><span className="sl-brand">Screenless</span></footer>
  </div>;
  return <Account.Provider value={{ email, state, signOut }}>{children}</Account.Provider>;
}

// Render only in the Settings sheet, never inside a generated answer.
export function CustomerAccount() {
  const account = useContext(Account);
  if (!account) return null;
  const pending = account.state === "pending";
  return <section className={css.account} aria-label="Screenless account">
    <div>
      <UserRound size={18} aria-hidden/>
      <p><small>Signed in as</small><bdi>{account.email}</bdi></p>
      <button type="button" disabled={pending} onClick={account.signOut}>{pending ? "Signing out…" : "Sign out"}</button>
    </div>
    {account.state === "failed" && <p role="alert">Couldn’t confirm sign-out. Check your connection and try again.</p>}
  </section>;
}
