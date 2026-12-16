// A transcript-only classification can travel via the client with its
// question. Sign the exact owner, words and time. It carries no tool or voice
// authority and is never placed in history, model context or user preferences.
const encode = new TextEncoder();
const ttl = 60_000;

export async function complexityHint(owner: string, text: string, issued = Date.now()) {
  const secret = process.env.THESYS_API_KEY;
  if (!secret) return;
  const key = await crypto.subtle.importKey("raw", encode.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const message = JSON.stringify(["screenless/workload/v1", owner, text.trim(), issued]);
  const signature = await crypto.subtle.sign("HMAC", key, encode.encode(message));
  return issued + "." + btoa(String.fromCharCode(...new Uint8Array(signature)));
}

export async function complexTurn(owner: string, text: string, hint: unknown) {
  if (typeof hint !== "string" || !/^\d{13}\.[A-Za-z0-9+/]{43}=$/.test(hint)) return false;
  const issued = Number(hint.slice(0, 13));
  const age = Date.now() - issued;
  if (age < -3000 || age > ttl) return false;
  return hint === await complexityHint(owner, text, issued);
}
