import { z } from "zod";

export const contextLimits = { city: 100, likes: 240, preferences: 240 } as const;
const contextField = (limit: number) =>
  z.string().max(limit).regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]*$/u).trim();

// Only the values explicitly saved in About me can accompany a request.
export const personalContextSchema = z.strictObject({
  city: contextField(contextLimits.city).refine(city => city.length !== 1),
  likes: contextField(contextLimits.likes),
  preferences: contextField(contextLimits.preferences),
}).refine(details => Object.values(details).some(Boolean));
// A single request may include at most three matching, explicitly shared notes.
export const recalledNotes = z.array(contextField(160).min(1)).max(3);
export type PersonalContext = z.infer<typeof personalContextSchema>;

export type ToolPreferences = {
  weather: boolean;
  web: boolean;
  images: boolean;
  calculator: boolean;
  composio: boolean;
};

export const DEFAULT_TOOLS: Readonly<ToolPreferences> = Object.freeze({
  weather: true,
  web: true,
  images: true,
  calculator: true,
  composio: true,
});

/** Legacy clients omit this field. Invalid preferences must never enable a tool. */
export function resolveToolPreferences(input: unknown): ToolPreferences | null {
  if (input === undefined) return { ...DEFAULT_TOOLS };
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const preferences = { ...DEFAULT_TOOLS };
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(preferences, key) || typeof value !== "boolean") return null;
    preferences[key as keyof ToolPreferences] = value;
  }
  return preferences;
}

/** The registry is code-owned. Browser-supplied names never resolve to handlers. */
export function enabledTools<T extends Partial<Record<keyof ToolPreferences, unknown>>>(
  registry: T,
  preferences: ToolPreferences,
): T[keyof T][] {
  const keys = Object.keys(DEFAULT_TOOLS) as (keyof ToolPreferences)[];
  return keys.filter((key) => preferences[key] && Object.hasOwn(registry, key)).map((key) => registry[key as keyof T]);
}
