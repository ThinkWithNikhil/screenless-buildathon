"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import css from "./sign-in.module.css";

type SignInProps = { google: boolean; emailOtp: boolean; error?: string };
type Action = "google" | "send" | "verify";

const endpoints = {
  google: "/api/auth/sign-in/social",
  send: "/api/auth/email-otp/send-verification-otp",
  verify: "/api/auth/sign-in/email-otp",
};

function failure(action: Action, status: number, code?: string) {
  if (status === 429) return "Too many attempts. Wait a minute and try again.";
  if (code === "OTP_EXPIRED") return "That code expired. Request a new one.";
  if (code === "TOO_MANY_ATTEMPTS") return "That code can’t be used again. Request a new one.";
  if (status === 403) return "This account can’t sign in to Screenless. Try another email.";
  if (action === "verify" && (status === 400 || status === 401)) {
    return "That code didn’t work. Check the latest email or request a new code.";
  }
  if (action === "send" && status === 400) return "Check your email address and try again.";
  if (action === "send") return "We couldn’t send a code. Please try again.";
  if (action === "google") return "We couldn’t open Google sign-in. Please try again.";
  return "We couldn’t sign you in. Please try again.";
}

export function SignIn({ google, emailOtp, error }: SignInProps) {
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [retryIn, setRetryIn] = useState(0);
  const [busy, setBusy] = useState<Action>();
  const [problem, setProblem] = useState(error);
  const field = useRef<HTMLInputElement>(null);
  const enabled = google || emailOtp;

  useEffect(() => {
    if (!retryIn) return;
    const timer = setTimeout(() => setRetryIn(retryIn - 1), 1000);
    return () => clearTimeout(timer);
  }, [retryIn]);

  async function submit(action: Action) {
    if (busy) return;
    setBusy(action);
    setProblem(undefined);
    const body = action === "google"
      ? { provider: "google", callbackURL: "/", errorCallbackURL: "/?authError=1", disableRedirect: true }
      : action === "send" ? { email: email.trim(), type: "sign-in" } : { email: email.trim(), otp };
    try {
      const response = await fetch(endpoints[action], {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        cache: "no-store", credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(20000),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || data.error || data.success === false) {
        setProblem(failure(action, response.status, data?.code));
        if (action === "verify") field.current?.select();
      } else if (action === "google") {
        const target = URL.canParse(data.url) ? new URL(data.url) : null;
        if (target?.origin === "https://accounts.google.com" && !target.username && !target.password) {
          window.location.assign(target.href);
        } else {
          setProblem(failure(action, 502));
        }
      } else if (action === "send") {
        setOtp("");
        setSent(true);
        setRetryIn(30);
        requestAnimationFrame(() => field.current?.focus());
      } else {
        window.location.replace("/");
      }
    } catch {
      setProblem("We couldn’t reach Screenless. Check your connection and try again.");
    } finally {
      setBusy(undefined);
    }
  }

  return <div className="sl" data-theme="dark" data-state={busy ? "working" : "idle"}>
    <main className={`sl-display ${css.display}`}>
      <div className="sl-sky" aria-hidden/>
      <div className={css.scroll}>
        <section className={css.panel} aria-labelledby="sign-in-title">
          <span className={css.mark} aria-hidden/>
          <h1 id="sign-in-title">{!enabled ? "Sign-in unavailable" : sent ? "Check your email" : "Sign in to Screenless"}</h1>
          {!enabled && !problem && <p>Screenless needs a sign-in method before you can open your workspace.</p>}
          {enabled && (sent
            ? <p id="code-sent" role="status">We sent a six-digit code to <bdi>{email.trim()}</bdi>.</p>
            : <p>New here? Signing in creates your account.</p>)}

          {google && !sent && <button className={css.google} type="button" disabled={!!busy} onClick={() => submit("google")}>
            <Image alt="" width={18} height={18} unoptimized src="/logos/google-light.svg"/>
            {busy === "google" ? "Opening Google…" : "Continue with Google"}
          </button>}
          {google && emailOtp && !sent && <div className={css.or}>or</div>}
          {emailOtp && <form method="post" onSubmit={event => {
            event.preventDefault();
            void submit(sent ? "verify" : "send");
          }}>
            {sent
              ? <input key="otp" ref={field} className={css.code} value={otp} aria-label="Six-digit code"
                aria-describedby="code-sent" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"
                placeholder="000000" required readOnly={!!busy} onChange={event => {
                  setOtp(event.target.value.replace(/\D/g, "").slice(0, 6));
                  setProblem(undefined);
                }}/>
              : <input key="email" ref={field} value={email} aria-label="Email address" type="email" autoComplete="email"
                placeholder="Email address" autoCapitalize="none" spellCheck={false} required maxLength={254} readOnly={!!busy}
                onChange={event => { setEmail(event.target.value); setProblem(undefined); }}/>}
            <button className={css.continue} type="submit" disabled={!!busy}>
              {sent ? busy === "verify" ? "Signing in…" : "Sign in" : busy === "send" ? "Sending code…" : "Email me a code"}
            </button>
          </form>}
          {problem && <p role="alert" className={css.error}>{problem}</p>}
          {sent && <div className={css.options}>
            <button type="button" disabled={!!busy} onClick={() => {
              setSent(false);
              setOtp("");
              setProblem(undefined);
              requestAnimationFrame(() => field.current?.select());
            }}>Change email</button>
            <button type="button" disabled={!!busy || retryIn > 0} onClick={() => submit("send")}>
              {busy === "send" ? "Sending…" : retryIn > 0 ? `Resend in ${retryIn}s` : "Resend code"}
            </button>
          </div>}
        </section>
      </div>
    </main>
    <footer className="sl-rail"><span className="sl-brand">Screenless</span></footer>
  </div>;
}
