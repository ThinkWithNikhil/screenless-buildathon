import { z } from "zod";
import { deliverySchema } from "./delivery";

export const voiceInput = z.strictObject({
  transcript: z.string().trim().min(1).max(4096).refine(t => !/[\p{Cc}\p{Cs}]/u.test(t)),
  live: z.boolean(),
});

// This control plane has no free-form instruction or tool field. The workspace
// always gets the user's original words, never a rewritten task from a model.
const decision = z.strictObject({
  kind: z.enum(["ask", "live", "quiet", "interrupt", "once", "read", "style", "unclear"]),
  task: z.boolean().optional(),
  workHint: z.string().max(64).optional(),
  delivery: deliverySchema.optional(),
  scope: z.enum(["turn", "session", "save", "forget"]).optional(),
  evidence: z.string().trim().min(1).max(512).optional(),
  welcome: z.string().trim().min(1).max(120)
    .refine(s => !/[<>={}`\/\p{Cc}\p{Cs}\p{Bidi_Control}]|https?:|www\./iu.test(s)).optional(),
  explicit: z.boolean().optional(),
});
export type VoiceDecision = z.infer<typeof decision>;

// Enforce the same boundary on both sides of the authenticated endpoint.
// Never let an embedded quote, a fabricated excerpt, a partial object, a
// fallback or a cached preference grant permission to capture audio.
export function verifiedDecision(data: unknown, transcript: string): VoiceDecision | undefined {
  const parsed = decision.safeParse(data);
  if (!parsed.success) return;
  const d = parsed.data;
  if (d.kind === "ask" || d.kind === "unclear" || d.kind === "interrupt")
    return { kind: d.kind, ...(d.kind === "ask" && d.workHint && { workHint: d.workHint }) };
  if (!d.explicit || !d.evidence || !transcript.includes(d.evidence)) return;
  const quoted = /["“”«»„「」『』`]|(?:^|\s)['‘].+?['’](?:$|[\s,.?!])/u.test(transcript);
  if (quoted && (d.kind === "live" || d.scope === "save" || d.scope === "forget"))
    return { kind: "unclear" };
  if (d.kind === "live" && d.task === undefined) return;
  if (d.scope === "forget" && d.delivery) return;
  if (d.kind === "style" && !Object.keys(d.delivery ?? {}).length &&
      d.scope !== "save" && d.scope !== "forget") return;
  if (d.kind === "read" && d.task) return;
  if (d.kind !== "live" || d.task !== false) delete d.welcome;
  return d;
}

export async function interpret(owner: string, transcript: string, live: boolean, signal: AbortSignal) {
  const response = await fetch("/api/voice/intent", {
    method: "POST", cache: "no-store", redirect: "error", credentials: "same-origin",
    headers: { "content-type": "application/json", "X-Screenless-Owner": owner },
    body: JSON.stringify({ transcript, live }), signal: AbortSignal.any([signal, AbortSignal.timeout(4300)]),
  });
  if (response.status === 401 || response.status === 403) throw Error("account");
  if (!response.ok) return;
  return verifiedDecision(await response.json(), transcript);
}
