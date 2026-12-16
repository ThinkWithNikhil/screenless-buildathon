import { z } from "zod";

export const homeStreamType = "application/x-ndjson";
export const duration = z.literal([5, 10, 15, 20, 25]);

// Model output can supply copy, a bounded duration and an artwork key. It
// cannot add markup, links or executable actions, even via a cached response.
const copy = (max: number) => z.string().trim().min(1).max(max)
  .refine(value => !/[\p{Cc}\p{Bidi_Control}<>\u2028\u2029]|(?:https?:|www\.|\]\()|\S+\.\p{L}{2,}\b/iu.test(value));
const idea = z.strictObject({
  title: copy(46),
  body: copy(126),
  reveal: copy(126).optional(),
  minutes: duration,
  motif: z.enum(["peaks", "sea", "orbit"]),
});

export type Idea = z.infer<typeof idea>;

export function admitIdea(candidate: unknown, minutes: number, others: Idea[]) {
  if (others.length >= 3) return;
  const item = idea.safeParse(candidate);
  if (!item.success || item.data.minutes > minutes) return;
  const title = item.data.title.toLowerCase();
  if (!others.some(other => other.motif === item.data.motif || other.title.toLowerCase() === title))
    return item.data;
}
