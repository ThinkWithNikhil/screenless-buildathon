import { createRemoteJWKSet, jwtVerify } from "jose";

const issuers = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export async function browserOwner(subject: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([process.env.APP_ID, subject]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export async function verifyIdentity(
  token: string, issuer: string, audience: string, owner: string | readonly string[],
  keys: import("jose").JWTVerifyGetKey,
) {
  const { payload } = await jwtVerify(token, keys, {
    issuer, audience, algorithms: ["RS256"], requiredClaims: ["exp", "sub", "email", "iat"],
  });
  if (payload.type !== "app" || typeof payload.sub !== "string" || !payload.sub.trim() ||
      typeof payload.email !== "string" || !(typeof owner === "string" ? [owner] : owner).some(email => email.toLowerCase() === String(payload.email).toLowerCase())) {
    return null;
  }
  return payload.sub;
}

export function localOrigin(headers: Headers) {
  const host = headers.get("host");
  if (process.env.SCREENLESS_AUTH !== "customer" && process.env.NODE_ENV === "development" && process.env.LOCAL_DEV_AUTH === "1" &&
      (host === "127.0.0.1:3000" || host === "localhost:3000")) {
    return `http://${host}`;
  }
  return null;
}

export async function identity(headers: Headers, ownerOnly = false) {
  if (localOrigin(headers)) return "local-development";
  const issuer = process.env.ACCESS_ISSUER;
  const audience = process.env.ACCESS_AUD;
  const owner = process.env.ACCESS_EMAIL?.trim();
  const token = headers.get("cf-access-jwt-assertion");
  if (!issuer || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
      !audience || !owner || !token || token.length > 16384) return null;
  let keys = issuers.get(issuer);
  if (!keys) {
    keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));
    issuers.set(issuer, keys);
  }
  try {
    const allowed = [owner];
    if (!ownerOnly && process.env.COMPOSIO_CALLBACK_VERIFIED === "1") {
      allowed.push(...(process.env.ACCESS_ALLOWED_EMAILS ?? "").split(",").map(email => email.trim()).filter(Boolean));
    }
    return await verifyIdentity(token, issuer, audience, allowed, keys);
  } catch {
    return null;
  }
}
