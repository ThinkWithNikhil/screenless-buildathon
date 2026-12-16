import { AudioLines, Check, ChevronDown, Undo2, Trash2 } from "lucide-react";
import { useState } from "react";
import type { Delivery } from "../voice/delivery";
import { useHost } from "./context";

function language(tag?: string) {
  if (!tag) return;
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(tag); }
  catch { return tag; }
}

function describe(style?: Delivery) {
  if (!style) return "Ask for a different language, pace or tone while you speak.";
  const labels = [
    language(style.language), style.mixing && "mixed with " + language(style.mixing),
    style.tone, style.warmth, style.formality, style.pace && style.pace + " pace",
    style.detail && style.detail + " replies", style.depth && style.depth + " explanations",
    style.energy && style.energy + " energy", style.voice && (style.voice === "marin" ? "Marin" : "Cedar"),
  ];
  const line = [...new Set(labels.filter(Boolean))].join(" · ");
  return line.slice(0, 1).toUpperCase() + line.slice(1);
}

// An explicit memory draft stays entirely on this device. Let the user save
// the current delivery instead without sending draft text for classification.
export function SaveCurrentStyle() {
  const { voice, memory, open } = useHost();
  const active = voice.temporary;
  if (!active || memory?.pending?.kind !== "add") return null;
  return <div className="sl-group">
    <button className="sl-item" type="button" onClick={() => {
      if (voice.saveStyle(active)) {
        memory.cancel();
        open("voice");
      }
    }}>
      <AudioLines size={17} aria-hidden/>
      <span className="sl-item-label">Save speaking style instead<small>{describe(active)}</small></span>
    </button>
  </div>;
}

export function SpeakingStyle() {
  const { voice, settings: { prefs } } = useHost();
  const [open, show] = useState(false);
  const active = voice.temporary;
  const saved = prefs.delivery;
  const style = active ?? saved;
  return <div className="sl-group">
    <button className="sl-item" type="button" onClick={() => show(!open)} aria-expanded={open}>
      <AudioLines size={18} aria-hidden/>
      <span className="sl-item-label">{active ? "Speaking style this session" : saved ? "Saved speaking style" : "Speaking style"}
        <small>{describe(style)}</small>
      </span>
      <ChevronDown size={16} aria-hidden style={{ rotate: open ? "180deg" : "0deg" }}/>
    </button>
    {active && <button className="sl-item" type="button" onClick={() => voice.saveStyle(active)}>
      <Check size={17} aria-hidden/>Remember on this device
    </button>}
    {open && <>
      <div className="sl-item">
        <span className="sl-item-label">Defaults on this device
          <small>{active && saved ? describe(saved) :
            "Changes below are saved for your account. Hands-free listening always starts off."}</small>
        </span>
      </div>
      {(["voice", "pace"] as const).map(key =>
        <label className="sl-item" key={key}>
          <span className="sl-item-label">{key === "voice" ? "Voice" : "Pace"}</span>
          <span className="sl-language"><select value={saved?.[key] ?? ""} onChange={event => {
            const next = { ...saved };
            const value = event.currentTarget.value;
            if (value) Object.assign(next, { [key]: value });
            else delete next[key];
            voice.saveStyle(Object.keys(next).length ? next : undefined);
          }}>
            <option value="">Automatic</option>
            {key === "voice" ? <>
              <option value="marin">Marin</option><option value="cedar">Cedar</option>
            </> : <>
              <option value="slow">Slow</option><option value="normal">Normal</option><option value="fast">Fast</option>
            </>}
          </select></span>
        </label>)}
      {active && <button className="sl-item" type="button" onClick={voice.resetStyle}>
        <Undo2 size={16} aria-hidden/>Reset this session
      </button>}
      {saved && <button className="sl-item" type="button" onClick={() => voice.saveStyle()}>
        <Trash2 size={16} aria-hidden/>Forget speaking style
      </button>}
    </>}
  </div>;
}
