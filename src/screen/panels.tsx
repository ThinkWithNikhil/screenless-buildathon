import { useRef, useState } from "react";
import {
  AudioLines, Bookmark, Brain, Calculator, CalendarDays, ChevronRight, CircleHelp, Clock3,
  CloudSun, Globe, History, ImageIcon, LayoutGrid, Mic, MicOff, Moon, Orbit,
  PanelsTopLeft, Plug, Settings2, Timer, UserRound, Wrench, type LucideIcon,
} from "lucide-react";
import type { PanelSection as Section } from "./programs";
import { contextLimits, personalContextSchema, type PersonalContext, type ToolPreferences } from "@/lib/tools/preferences";
import { SavedPanel } from "@/saved";
import { Accounts } from "@/connections";
import { MoonPanel } from "@/moon";
import { CalendarPanel } from "@/calendar";
import { SoundsPanel } from "@/sounds";
import { TimersPanel } from "@/timers";
import { useHost } from "./context";
import { MemoryPanel } from "./memory-panel";
import { SpeakingStyle, SaveCurrentStyle } from "./speaking-style";
import { RecentSpaces } from "./spaces";
import { BackgroundSettingsPanel } from "./home-background";
import type { WidgetKey } from "./preferences";
import css from "./personal-context.module.css";

type Entry = [string, LucideIcon, string?];
export const sectionsUI: Record<Section, Entry> = {
  settings: ["Settings", Settings2],
  tools: ["Tools", Wrench],
  history: ["Recent spaces", History],
  saved: ["Saved", Bookmark],
  memory: ["Memory", Brain],
  accounts: ["App gallery", LayoutGrid],
  voice: ["Voice", Mic],
  widgets: ["Widgets", PanelsTopLeft],
  moon: ["Moon phase", Moon],
  sounds: ["Ambient sounds", AudioLines],
  timers: ["Timers", Timer],
  calendar: ["Calendar", CalendarDays, "Browse dates"],
};
const capabilities: Record<keyof ToolPreferences, Entry> = {
  web: ["Web search", Globe, "Home can show Wikipedia reads for your approximate country. Interests are matched on this device."],
  images: ["Image search", ImageIcon],
  weather: ["Weather", CloudSun, "Add a city in About me for a forecast on Home."],
  calculator: ["Calculator", Calculator],
  composio: ["Connected apps", Plug, "Use data from apps you connect. You review calendar changes before saving."],
};
const switches = {
  homeFocus: ["Personalized briefing", PanelsTopLeft, "Share up to six Home titles and timing details from events, tasks, Saved and recent spaces for suggested questions. No message content."],
  homeIdeas: ["Home ideas", Orbit, "Suggest activities for shared interests."],
  hour24: ["24-hour time", Clock3],
  feedback: ["Interface sounds", AudioLines],
  timers: ["Active timers", Timer], sounds: ["Now playing", AudioLines],
} as Record<WidgetKey | "homeFocus" | "homeIdeas" | "feedback" | "hour24", Entry>;

function Label({ entry: [name, Icon, subtitle] }: { entry: Entry }) {
  return <><span className="sl-badge"><Icon size={18} aria-hidden /></span>
    <span className="sl-item-label">{name}{subtitle && <small>{subtitle}</small>}</span></>;
}

export function Go({ to }: { to: Section }) {
  const { open, connections, memory } = useHost();
  const count = to === "accounts" ? connections.accounts.filter(app => app.connected).length : 0;
  const description = to === "memory" ? memory?.items.length || null : count ? count + " connected" : null;
  return <button className="sl-item" onClick={() => open(to)}>
    <Label entry={sectionsUI[to]} />
    {description && <span className="sl-meta">{description}</span>}
    <ChevronRight className="sl-chevron" size={16} aria-hidden />
  </button>;
}

function Toggle({ entry, value, set, disabled }: {
  entry: Entry; value: boolean; set: (value: boolean) => void; disabled?: boolean;
}) {
  return <button type="button" className="sl-item" role="switch" aria-checked={value} disabled={disabled}
    data-preview={entry === switches.feedback ? "feedback" : undefined}
    onClick={() => set(!value)}>
    <Label entry={entry} /><span className="sl-switch" aria-hidden />
  </button>;
}

export function Capability({ name }: { name: keyof ToolPreferences }) {
  const { settings: { prefs, update }, integrations, configured } = useHost();
  const available = name === "composio" ? integrations : name === "weather" || name === "web" || configured;
  return <Toggle entry={capabilities[name]} value={available && prefs.tools[name]} disabled={!available}
    set={value => update({ tools: { ...prefs.tools, [name]: value } })} />;
}

export function Switch({ name }: { name: keyof typeof switches }) {
  const { settings: { prefs, update } } = useHost();
  if (name === "homeFocus") return <Toggle entry={switches.homeFocus} value={prefs.homeFocus === true}
    set={value => update({ homeFocus: value })}/>;
  if (name === "homeIdeas") return <Toggle entry={switches.homeIdeas} value={prefs.homeIdeas !== false}
    set={value => update({ homeIdeas: value })}/>;
  if (name === "feedback" || name === "hour24") {
    return <Toggle entry={switches[name]} value={prefs[name]} set={value => update({ [name]: value })} />;
  }
  return <Toggle entry={switches[name]} value={prefs.widgets[name]}
    set={value => update({ widgets: { ...prefs.widgets, [name]: value } })} />;
}

function AboutMe() {
  const { editingProfile, finishProfile, settings: { prefs: { personalContext: saved, shareInterest }, ready, update } } = useHost();
  const [share, setShare] = useState(!!shareInterest);
  const [draft, setDraft] = useState<PersonalContext | undefined>(() => editingProfile ? saved ?? { city: "", likes: "", preferences: "" } : undefined);
  const [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  function finish() {
    finishProfile();
    setDraft(undefined);
    setError("");
    button.current?.focus({ preventScroll: true });
  }
  function save() {
    if (!draft) return;
    if (draft.city.trim().length === 1) return setError("Use at least two characters for your city, or leave it blank.");
    const parsed = personalContextSchema.safeParse({
      city: draft.city, likes: draft.likes.replace(/\s+/gu, " "), preferences: draft.preferences.replace(/\s+/gu, " "),
    });
    if (!parsed.success) return setError("Enter a city, an interest or a preference using plain text.");
    if (update({ personalContext: parsed.data, shareInterest: share && !!parsed.data.likes })) finish();
  }
  return <div className="sl-group">
    <button ref={button} type="button" className="sl-item" disabled={!ready}
      aria-expanded={!!draft} onClick={() => {
        setShare(!!shareInterest);
        if (draft) finish();
        else setDraft(saved ?? { city: "", likes: "", preferences: "" });
      }}>
      <Label entry={["About me", UserRound]} />
      <span className="sl-meta">{saved ? "On" : "Off"}</span>
      <ChevronRight className={css.arrow} size={16} aria-hidden />
    </button>
    {draft && <div className={css.editor} role="group" aria-label="About me">
      <label>City
        <input type="text" autoComplete="off" minLength={2} maxLength={contextLimits.city} value={draft.city}
          onChange={e => setDraft({ ...draft, city: e.target.value })} />
      </label>
      <label>Things I like
        <textarea rows={2} autoComplete="off" maxLength={contextLimits.likes} value={draft.likes}
          onChange={e => { setShare(false); setDraft({ ...draft, likes: e.target.value }); }} />
      </label>
      {!!draft.likes.trim() && <Toggle entry={["Personalize Home ideas", Orbit,
        "Share one interest with OpenAI through OpenUI for each set of ideas. Separate interests with commas."]}
        value={share} set={setShare}/>}
      <label>Preferences and limits
        <textarea rows={2} autoComplete="off" maxLength={contextLimits.preferences} value={draft.preferences}
          onChange={e => setDraft({ ...draft, preferences: e.target.value })} />
      </label>
      <p className="sl-note">Saved here. Screenless can share relevant details with OpenAI through OpenUI when you ask a question. When Weather is on,
        Screenless shares your city with Open-Meteo for the Home forecast.</p>
      {saved && <p className="sl-note">Clearing details leaves earlier conversations intact.</p>}
      {error && <p className="sl-note" role="alert">{error}</p>}
      <div className={css.actions}>
        {saved && <button type="button" onClick={() => {
          update({ personalContext: undefined });
          finish();
        }}>Clear details</button>}
        <button type="button" onClick={finish}>Cancel</button>
        <button type="button" className="sl-action" onClick={save}>{saved ? "Save" : "Save & use"}</button>
      </div>
    </div>}
  </div>;
}

export const details = ["background", "memory", "saved", "personal", "accounts", "storage", "voice", "history",
  "sounds", "calendar", "timers", "moon"] as const;

export function Detail({ name }: { name: typeof details[number] }) {
  const { owner, savedQuery, settings: { prefs, update, ready }, calendarDay, timers, sounds, send, voice, configured, connections, integrations, requestedApp, workspace, open } = useHost();
  switch (name) {
    case "personal": return ready === false ? null : <AboutMe key={JSON.stringify([owner, prefs.personalContext, prefs.shareInterest])}/>;
    case "background": return <BackgroundSettingsPanel key={owner}/>;
    case "memory": return <><SaveCurrentStyle/><MemoryPanel key={owner}/></>;
    case "saved": return <SavedPanel key={savedQuery} initialQuery={savedQuery}/>;
    case "accounts": return integrations ? <Accounts connections={connections} requestedApp={requestedApp}
      onEnable={() => open("tools")} onAsk={configured ? send : undefined} busy={workspace.busy || workspace.loading}/> :
      <p className="sl-note">Connected apps aren’t available yet. You can still use the rest of Screenless.</p>;
    case "storage":
      return <p className="sl-note">OpenUI Cloud saves questions, answers and app results. This browser stores memories, saved items, layout, timers and preferences. Background preparation stores the sources you enable and their latest briefing on the server.</p>;
    case "voice":
      return <>
        {voice.live && <button type="button" className="sl-action" onClick={() => voice.stop()}>
          <MicOff size={17} aria-hidden/>Stop conversation
        </button>}
        <label className="sl-language">Voice language
          <select value={prefs.lang} disabled={voice.active || voice.live} onChange={e => update({ lang: e.target.value })}>
            <option value="">Automatic</option>
            <option value="en-IN">English (India)</option><option value="en-US">English (US)</option>
            <option value="en-GB">English (UK)</option><option value="hi-IN">Hindi</option>
            <option value="te-IN">Telugu</option><option value="es-ES">Spanish</option>
            <option value="de-DE">German</option><option value="fr-FR">French</option>
            <option value="ja-JP">Japanese</option>
          </select>
        </label>
        <SpeakingStyle key={owner}/>
        {voice.supported ? <div className="sl-group">
          {voice.live ? <div className="sl-item">
            <Label entry={["“Go silent”", MicOff, "End the conversation and turn off the microphone."]}/>
          </div> : <>
            <div className="sl-item">
              <Label entry={["“Talk to me”", Mic, "Ask for a conversation in your own words. The microphone stays on until you stop or say “Go silent”."]}/>
            </div>
            <div className="sl-item">
              <Label entry={["“Read this aloud”", AudioLines, "Hear a card once. Other replies stay silent."]}/>
            </div>
          </>}
        </div> : <p className="sl-note" role="status">Microphone unavailable. Check microphone access in your browser and device settings.</p>}
        <p className="sl-note">OpenAI transcribes your speech and interprets voice requests. Replies use an AI-generated voice. Screenless doesn’t save audio.</p>
      </>;
    case "calendar": return <CalendarPanel initialDay={calendarDay} onPlan={date => send("Help me plan " +
      date.toLocaleDateString("en-US", { dateStyle: "full" }) + ". ")} />;
    case "moon": return <MoonPanel hour24={prefs.hour24}/>;
    case "timers": return <TimersPanel timers={timers} hour24={prefs.hour24}/>;
    case "sounds": return <SoundsPanel sounds={sounds}/>;
    case "history": return <RecentSpaces/>;
    default: return <CircleHelp aria-label="Section unavailable" />;
  }
}
