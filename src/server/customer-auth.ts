import { betterAuth } from "better-auth";
import { emailOTP } from "better-auth/plugins/email-otp";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { D1Database } from "@cloudflare/workers-types";
import { identity as accessIdentity } from "./access";

declare global {
  interface CloudflareEnv { AUTH_DB?: D1Database }
}

export function customerMode() {
  return process.env.SCREENLESS_AUTH === "customer";
}

export function authOrigin() {
  return process.env.NODE_ENV === "development" ? "http://127.0.0.1:3000" : "https://screenless.example.com";
}

export function providers() {
  const ready = customerMode() && !!process.env.APP_ID && (process.env.BETTER_AUTH_SECRET?.trim().length ?? 0) >= 32;
  return {
    google: ready && Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    emailOtp: ready && Boolean(process.env.RESEND_API_KEY && process.env.AUTH_EMAIL_FROM),
  };
}

// Use a request-scoped binding. No in-memory or local identity fallback on a
// failed read, misconfigured Worker or missing database.
export function database() {
  const db = getCloudflareContext().env.AUTH_DB;
  if (!db) throw new Error("Account database unavailable");
  return db;
}

async function sendCode(email: string, otp: string) {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(12000),
    headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.AUTH_EMAIL_FROM, to: [email], subject: "Your Screenless sign-in code",
      text: "Your Screenless sign-in code is " + otp + ". It expires in five minutes.\n\nIf you didn’t request this, ignore this email.",
    }),
  });
  if (!response.ok || !(await response.json() as { id?: string }).id) throw new Error("Email delivery unavailable");
}

export function createCustomerAuth(db: D1Database, onDelivery?: () => void) {
  const enabled = providers();
  if (!enabled.google && !enabled.emailOtp) throw new Error("Sign-in is unavailable");
  const baseURL = authOrigin();
  return betterAuth({
    appName: "Screenless",
    database: db,
    baseURL,
    secret: process.env.BETTER_AUTH_SECRET,
    trustedOrigins: [baseURL],
    telemetry: { enabled: false },
    logger: { disabled: true },
    advanced: {
      cookiePrefix: "screenless",
      useSecureCookies: baseURL.startsWith("https:"),
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    // Fixed lifetime. A Server Component reading the session cannot refresh
    // the browser cookie, so its expiry stays aligned with the database.
    session: { expiresIn: 7 * 86400, disableSessionRefresh: true },
    account: { encryptOAuthTokens: true },
    user: {
      validateUserInfo({ user, source }) {
        if (user.emailVerified !== true) return { error: "email_not_verified" };
        // Google is authoritative for Gmail and managed Workspace addresses.
        // Other addresses can prove current ownership with an email code.
        if (source.method === "oauth" && !user.email?.toLowerCase().endsWith("@gmail.com") && !source.oauth?.profile?.hd) {
          return { error: "use_email_code" };
        }
      },
    },
    rateLimit: {
      enabled: true, storage: "database", window: 60, max: 30,
      customRules: {
        "/email-otp/send-verification-otp": { window: 60, max: 3 },
        "/sign-in/email-otp": { window: 60, max: 8 },
        "/sign-in/social": { window: 60, max: 10 },
      },
    },
    socialProviders: enabled.google ? {
      google: { clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! },
    } : {},
    plugins: enabled.emailOtp ? [emailOTP({
      expiresIn: 300, otpLength: 6, allowedAttempts: 3, storeOTP: "hashed",
      async sendVerificationOTP({ email, otp, type }) {
        if (type !== "sign-in") throw new Error("Unsupported email operation");
        await sendCode(email, otp);
        onDelivery?.();
      },
    })] : [],
  });
}

export class OwnerLinkRequired extends Error {}

// Never assign a private workspace using only an email match. During rollout
// the original owner proves both identities in the same protected browser.
async function resolveWorkspace(db: D1Database, user: { id: string; email: string }, headers: Headers) {
  const link = () => db.prepare("SELECT subject FROM workspace_owner WHERE userId = ?").bind(user.id).first<string>("subject");
  const existing = await link();
  if (existing) return { subject: existing, linkedOwner: true };
  if (user.email.toLowerCase() !== process.env.ACCESS_EMAIL?.trim().toLowerCase()) {
    return { subject: "user_" + user.id, linkedOwner: false };
  }
  const subject = await accessIdentity(headers, true);
  if (!subject) throw new OwnerLinkRequired();
  await db.prepare("INSERT INTO workspace_owner (userId, subject) VALUES (?, ?) ON CONFLICT DO NOTHING")
    .bind(user.id, subject).run();
  if (await link() !== subject) throw new OwnerLinkRequired();
  return { subject, linkedOwner: true };
}

export async function currentSession(headers: Headers) {
  if (!customerMode()) {
    const subject = await accessIdentity(headers);
    if (!subject) return null;
    const linkedOwner = process.env.NODE_ENV === "development" && subject === "local-development";
    return { subject, account: null, integrations: Boolean(process.env.COMPOSIO_API_KEY), linkedOwner };
  }
  const enabled = providers();
  if (!headers.has("cookie") || (!enabled.emailOtp && !enabled.google)) return null;
  const db = database();
  const result = await createCustomerAuth(db).api.getSession({
    headers, query: { disableCookieCache: true, disableRefresh: true },
  });
  if (!result?.user.emailVerified || result.session.expiresAt.getTime() <= Date.now()) return null;
  const { subject, linkedOwner } = await resolveWorkspace(db, result.user, headers);
  // Preserve the original private workspace's pilot while the project verifier
  // is being tested. A customer email or client-supplied ID cannot opt in.
  const rollout = process.env.COMPOSIO_CALLBACK_VERIFIED;
  return {
    subject, linkedOwner,
    integrations: Boolean(process.env.COMPOSIO_API_KEY) && (rollout === "1" || (rollout === undefined && linkedOwner)),
    account: { email: result.user.email, expiresAt: result.session.expiresAt.getTime() },
  };
}
