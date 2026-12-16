import { z } from "zod";

export const planPrefix = "Update this card using the submitted form";
export const planKey = "slPlan:";

// Only short, visible labels can cross the review boundary. Neither an action
// nor a destination is part of the model's schema. No free-form answer fields.
const sensitive = /\b(?:passwords?|passcode|passphrase|pin|otp|cvv|ssn|aadhaar|passport|e-?mail|phone|mobile number|address|login|log in|sign in|authentication|2fa|one[ -]time code|verification code|security code|recovery code|api (?:key|token)|access token|private key|seed phrase|secret|bank account|account number|credit card|debit card|card number|date of birth|medical history|diagnosis)\b/i;
const text = (limit: number) => z.string().trim().min(1).max(limit).refine(value =>
  /^[\p{L}\p{M}\p{N}\p{Sc} &'’.,!?+%()–—-]+$/u.test(value.replace(/\b\d{1,2}:\d\d\b/g, "time")) &&
  !/(?:\.[\p{L}]|\d(?:[ .-]*\d){5})/u.test(value) && !sensitive.test(value.replace(/ +/g, " ")));
const distinct = (items: string[]) =>
  new Set(items.map(item => item.toLowerCase().replace(/\s+/g, " "))).size === items.length;
const title = text(64);
const label = text(52);
const choice = text(40);
const question = z.strictObject({ label, options: z.array(choice).min(2).max(4).refine(distinct) });
export const planSchema = z.strictObject({
  title, questions: z.array(question).min(2).max(4).refine(items => distinct(items.map(item => item.label))),
});
export const submittedPlan = z.strictObject({
  title, choices: z.array(z.strictObject({ label, choice })).min(2).max(4)
    .refine(items => distinct(items.map(item => item.label))),
});
export type Plan = z.infer<typeof planSchema>;

// The renderer already scopes state per answer. Also distinguish two sets of
// options in one answer, and never apply an old ordinal to changed content.
export function planField(plan: Plan) {
  let hash = 2166136261;
  for (const char of JSON.stringify(plan)) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return planKey + (hash >>> 0).toString(36);
}

const draftSchema = z.strictObject({
  step: z.number().int().min(0).max(4),
  picks: z.array(z.number().int().min(0).max(3).nullable()).min(2).max(4),
});
export type PlanDraft = z.infer<typeof draftSchema>;

export function restoreDraft(plan: Plan, value: unknown): PlanDraft {
  const parsed = draftSchema.safeParse(value);
  const count = plan.questions.length;
  if (parsed.success) {
    const { step, picks } = parsed.data;
    if (picks.length === count && step <= count &&
        picks.every((pick, index) => pick === null ? index >= step : pick < plan.questions[index].options.length))
      return parsed.data;
  }
  return { step: 0, picks: plan.questions.map(() => null) };
}

// Selecting, advancing and reviewing can never submit. Only the final button
// can request a message, rebuilt from the very same labels shown on review.
export function planMessage(plan: Plan, value: unknown) {
  const { step, picks } = restoreDraft(plan, value);
  if (step !== plan.questions.length) return;
  const data = submittedPlan.safeParse({
    title: plan.title,
    choices: plan.questions.map(({ label, options }, i) => ({ label, choice: options[picks[i]!] })),
  });
  if (data.success) return planPrefix + "\n" + JSON.stringify(data.data);
}
