import { useCallback, useEffect, useState } from "react";
import { z } from "zod";
import { deliverySchema } from "../voice/delivery";
import { DEFAULT_TOOLS, personalContextSchema } from "@/lib/tools/preferences";

export const widgetKeys = ["timers", "sounds"] as const;
export type WidgetKey = typeof widgetKeys[number];
const schema = z.object({
  version: z.literal(2).default(2),
  feedback: z.boolean().default(false),
  hour24: z.boolean(),
  // A remembered preference is never permission to open the microphone.
  delivery: deliverySchema.optional(),
  lang: z.string(),
  homeIdeas: z.boolean().optional(),
  homeFocus: z.boolean().optional(),
  shareInterest: z.boolean().optional(),
  personalContext: personalContextSchema.optional(),
  widgets: z.object({ timers: z.boolean(), sounds: z.boolean() }),
  tools: z.object({ weather: z.boolean(), web: z.boolean(), images: z.boolean(), calculator: z.boolean(), composio: z.boolean().default(true) }),
});
export type Preferences = z.infer<typeof schema>;
const defaults: Preferences = {
  version: 2, feedback: false, hour24: false, lang: "",
  widgets: { timers: true, sounds: true }, tools: DEFAULT_TOOLS,
};
const unavailable = { ...defaults, homeIdeas: false, tools: { ...defaults.tools, composio: false } };

function normalize(input: unknown) {
  const next = schema.parse(input);
  if (!next.personalContext) delete next.personalContext;
  if (!next.delivery || !Object.keys(next.delivery).length) delete next.delivery;
  if (!next.personalContext?.likes || !next.shareInterest) delete next.shareInterest;
  if (next.homeIdeas === undefined) delete next.homeIdeas;
  return next;
}

export function readPreferences(value: string | null) {
  // Obsolete appearance, provider and read-aloud settings are ignored.
  return value === null ? defaults : normalize(JSON.parse(value));
}

export const preferenceKey = (owner: string) => "screenless:preferences:v1:" + owner;

// Discard only obsolete keys for this account. Keep unknown fields written
// by newer clients, and never let failed cleanup hide valid saved settings.
export function restorePreferences(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, owner: string) {
  const key = preferenceKey(owner);
  const raw = storage.getItem(key);
  const previous = raw === null ? undefined : JSON.parse(raw);
  const prefs = previous === undefined ? defaults : normalize(previous);
  try {
    storage.removeItem("openui-cloud:selected-model");
    storage.removeItem("screenless:model:v1:" + owner);
    if (previous && ("speak" in previous || "talkBack" in previous || "dictation" in previous || "model" in previous)) {
      delete previous.speak;
      delete previous.talkBack;
      delete previous.dictation;
      delete previous.model;
      if (storage.getItem(key) === raw) storage.setItem(key, JSON.stringify(previous));
    }
  } catch { /* Read-only browser storage. Obsolete fields stay inert. */ }
  return prefs;
}

class ProfileChanged extends Error {
  constructor(readonly latest: Preferences) {
    super("About me changed in another tab. Check your details before saving again.");
  }
}

export function savePreferences(storage: Pick<Storage, "getItem" | "setItem">, owner: string,
  current: Preferences, patch: Partial<Preferences>) {
  const key = preferenceKey(owner);
  // Use a single owner-scoped snapshot. A stale tab changing the clock must
  // never restore another tab's cleared profile or withdrawn consent.
  const raw = storage.getItem(key);
  let latest: Preferences;
  try { latest = readPreferences(raw); } catch { latest = unavailable; }
  if ((patch.personalContext || patch.shareInterest) &&
      (current.shareInterest !== latest.shareInterest ||
       JSON.stringify(current.personalContext) !== JSON.stringify(latest.personalContext)))
    throw new ProfileChanged(latest);
  if (patch.delivery && JSON.stringify(current.delivery) !== JSON.stringify(latest.delivery)) {
    const changed = new ProfileChanged(latest);
    changed.message = "Speaking style changed in another tab. Review it before saving again.";
    throw changed;
  }
  const next = normalize({ ...latest, ...patch });
  if (next.personalContext?.likes !== latest.personalContext?.likes && !patch.shareInterest)
    delete next.shareInterest;
  storage.setItem(key, JSON.stringify(next));
  return next;
}

export function usePreferences(owner: string) {
  const key = preferenceKey(owner);
  const [loadedKey, setLoadedKey] = useState("");
  const [stored, setPrefs] = useState(defaults);
  // A failed opt-out still applies in this tab, even after a storage event
  // or an unrelated setting is saved. Never retry a failed opt-in.
  const [local, setLocal] = useState<{ key: string; patch: Partial<Preferences> }>();
  const override = local?.key === key ? local.patch : undefined;
  // Do not expose the previous owner's details during a change of identity.
  const ready = loadedKey === key;
  const prefs = !ready ? defaults : override ? { ...stored, ...override } : stored;
  const [error, setError] = useState("");
  useEffect(() => {
    function sync() {
      try {
        setPrefs(restorePreferences(localStorage, owner));
        setError("");
      } catch {
        setPrefs(unavailable);
        setError("Couldn’t restore settings. Connected apps and Home ideas are off.");
      }
      setLoadedKey(key);
    }
    const changed = (event: StorageEvent) => { if (event.key === key || event.key === null) sync(); };
    sync();
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [key, owner]);
  const update = useCallback((patch: Partial<Preferences>) => {
    if (!ready) return false;
    try {
      setPrefs(savePreferences(localStorage, owner, stored, patch));
      if (override) {
        const remaining = { ...override };
        for (const field of Object.keys(patch) as (keyof Preferences)[]) delete remaining[field];
        setLocal(Object.keys(remaining).length ? { key, patch: remaining } : undefined);
      }
      setError("");
      return true;
    } catch (error) {
      if (error instanceof ProfileChanged) {
        setPrefs(error.latest);
        setError(error.message);
        return false;
      }
      if (Object.hasOwn(patch, "delivery")) {
        if (!patch.delivery) setLocal({ key, patch: { ...override, delivery: undefined } });
        setError(patch.delivery ? "Couldn’t save speaking style. Allow site storage and try again." :
          "Style reset for this tab. Clear site storage to remove it permanently.");
        return false;
      }
      if (Object.hasOwn(patch, "personalContext")) {
        setLocal({ key, patch: { ...override, shareInterest: undefined, ...(!patch.personalContext && { personalContext: undefined }) } });
        setError(patch.personalContext ? "Couldn’t save your details. Allow site storage and try again." :
          "Details are off in this tab. Clear them in site storage to keep them off after reload.");
        return false;
      }
      setLocal({ key, patch: { ...override, ...patch, shareInterest: undefined, homeIdeas: false, homeFocus: false } });
      setError("Couldn’t save settings. Home ideas are off in this tab. Allow site storage to save changes.");
      return false;
    }
  }, [owner, key, override, stored, ready]);
  return { ready, prefs, update, error, clearError: () => setError("") };
}
