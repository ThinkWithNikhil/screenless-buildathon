import { Mic, MicOff, Square, Volume2, X } from "lucide-react";
import type { useHold } from "@/voice/use-hold";
import { useHost, type Host } from "./context";
import { SystemClock } from "./home";

type Props = {
  state: Host["voice"]["status"] | "working" | "speaking" | "preparing" | "live";
  hold: ReturnType<typeof useHold>;
  selection: boolean;
  stop(): void;
};

export function VoiceRail({ state, hold, selection, stop }: Props) {
  const { voice, workspace, reset } = useHost();
  const canceling = hold.cancelOnRelease && voice.active;
  const error = state === "idle" || state === "live" ? voice.error : null;
  const label = error || (canceling ? "Release to cancel" : {
    starting: voice.live ? "Connecting…" : "Starting…", listening: "Listening", finishing: "Understanding…",
    working: workspace.loading ? "Restoring…" : workspace.activity ?? "Thinking",
    speaking: "AI voice", preparing: "Preparing voice…", live: "Mic on", idle: "",
  }[state]);
  const pending = voice.live || state === "working" || state === "speaking" || state === "finishing" || state === "preparing";
  const busy = state === "starting" || state === "finishing" || state === "working" || state === "preparing";

  return <footer className="sl-rail">
    <button className="sl-brand" onClick={reset} title="Screenless home" aria-label="Screenless home">
      <span>Screenless</span>
    </button>
    <div className="sl-command" data-error={!!error}>
      {/* Keep a single pointer target through permission, capture and release. */}
      {voice.live ? <button type="button" className="sl-hold sl-conversation" onClick={stop}
        title="End conversation" aria-label="End conversation and stop microphone" aria-describedby="sl-voice-status">
        <span className="sl-live-mark" aria-hidden><Mic size={14}/></span>
        <span className="sl-cue" key={label} aria-hidden>
          {state === "listening" && <span className="sl-meter"><i/><i/><i/><i/><i/></span>}
          {state === "speaking" && <Volume2 size={15}/>}
          {label}
        </span>
        <span className="sl-end" aria-hidden><Square size={10} fill="currentColor"/></span>
      </button> : <button type="button" className="sl-hold" {...hold.bind}
        aria-label={selection ? "Hold to ask about selection" : "Hold to speak"}
        aria-pressed={hold.held && voice.active} aria-describedby={label ? "sl-voice-status" : undefined}
        data-selection={selection} data-canceling={canceling}>
        <span className="sl-cue" key={label} aria-hidden>
          {error ? <MicOff size={16}/> : canceling ? <X size={16}/> :
            state === "listening" ? <span className="sl-meter">
              <i/><i/><i/><i/><i/>
            </span> :
            state === "speaking" ? <Volume2 size={17}/> :
            busy ? <span className="sl-progress"><i/><i/><i/></span> :
            <Mic size={17}/>}
          {label ? <span>{label}</span> : <>
            <span className="sl-key">Hold <kbd>Space</kbd> {selection ? "to ask about selection" : "to speak"}</span>
            <span className="sl-touch">{selection ? "Ask about selection" : "Hold to speak"}</span>
          </>}
        </span>
      </button>}
      <span role="status" aria-atomic="true" id="sl-voice-status" className="sl-sr">{label}</span>
      {!voice.live && pending && <button className="sl-icon sl-stop" aria-label="Stop" onClick={stop}>
        <Square size={11} fill="currentColor"/>
      </button>}
      {!voice.live && error && <button className="sl-icon sl-stop" aria-label="Dismiss voice message" onClick={voice.clearError}>
        <X size={15}/>
      </button>}
    </div>
    <SystemClock/>
  </footer>;
}
