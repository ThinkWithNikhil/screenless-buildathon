import { z } from "zod";

// A preference can describe delivery, never a tool, prompt or microphone mode.
// The only strings outside the closed vocabulary are short language tags.
const language = z.string().max(15).regex(/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2}|-[0-9]{3})?$/);
export const deliverySchema = z.strictObject({
  language: language.optional(),
  mixing: language.optional(),
  tone: z.enum(["casual", "professional", "warm", "direct", "playful", "neutral", "patient"]).optional(),
  warmth: z.enum(["neutral", "warm"]).optional(),
  formality: z.enum(["casual", "polite", "formal"]).optional(),
  pace: z.enum(["slow", "normal", "fast"]).optional(),
  detail: z.enum(["brief", "balanced", "detailed"]).optional(),
  depth: z.enum(["simple", "general", "expert"]).optional(),
  energy: z.enum(["low", "normal", "high"]).optional(),
  voice: z.enum(["marin", "cedar"]).optional(),
});
export type Delivery = z.infer<typeof deliverySchema>;
