import { useLayoutEffect, useState } from "react";
import { Brain, ChevronRight, Orbit, Pencil, Trash2 } from "lucide-react";
import { useHost } from "./context";
import { memoryInterests, memoryLength, type Memory, type MemoryItem } from "./memory";
import css from "./memory-panel.module.css";

function RecallOptions({ memory }: { memory: Memory }) {
  const interests = memoryInterests(memory.items);
  const { settings: { prefs } } = useHost();
  return <>
    <div className="sl-group">
      <button type="button" className="sl-item" role="switch" aria-checked={memory.sharing}
        onClick={() => memory.setSharing(!memory.sharing)}>
        <Brain size={18} aria-hidden/>
        <span className="sl-item-label">Use in answers<small>Share up to three relevant memories per request.</small></span>
        <span className="sl-switch" aria-hidden/>
      </button>
      {(!!interests.length || memory.shareHome) && <button type="button" className="sl-item" role="switch" aria-checked={memory.shareHome}
        onClick={() => memory.setShareHome(!memory.shareHome)}>
        <Orbit size={18} aria-hidden/>
        <span className="sl-item-label">Home ideas<small>Share one interest for each set of ideas.
          {prefs.homeIdeas === false && " Generation is off in Widgets."}</small></span>
        <span className="sl-switch" aria-hidden/>
      </button>}
    </div>
    <p className="sl-note">Sharing sends selected details to OpenAI through OpenUI. These choices cover new memories too. Removing a memory leaves earlier conversations intact.</p>
  </>;
}

function ReviewNote({ initial, existing, commit, cancel, forget }: {
  initial: string; existing?: boolean; commit(value: string): void; cancel(): void; forget?(): void;
}) {
  const { bindActions } = useHost();
  const [value, update] = useState(initial);
  const valid = !!value.trim() && value.length <= memoryLength;
  useLayoutEffect(() => {
    if (!existing && valid) return bindActions?.("memory", value, { remember: () => commit(value) });
  });
  const [editing, edit] = useState(!!existing || initial.length > memoryLength);
  return <div className={css.review}>
    <h3>{existing ? "Edit memory" : "Remember this?"}</h3>
    {editing ? <textarea aria-label="Memory text" maxLength={memoryLength} rows={3} dir="auto" value={value}
      onChange={event => update(event.currentTarget.value.replace(/[\r\n]+/g, " "))}/> :
      <p className={css.quote} dir="auto">{value}</p>}
    {value.length > memoryLength && <p role="alert">Shorten this to {memoryLength} characters.</p>}
    <div className={css.actions}>
      {forget ? <button type="button" onClick={forget}><Trash2 size={15}/>Forget</button> :
        !editing && <button type="button" onClick={() => edit(true)}><Pencil size={15}/>Edit</button>}
      <button type="button" onClick={cancel}>Cancel</button>
      <button type="button" disabled={!valid} onClick={() => commit(value)}>
        {existing ? "Save" : "Remember"}
      </button>
    </div>
  </div>;
}

function ConfirmRemoval({ item, remove, cancel }: { item?: MemoryItem; remove(): void; cancel(): void }) {
  return <div className={css.review}>
    <h3>{item ? "Forget this memory?" : "Forget all memories?"}</h3>
    {item ? <p className={css.quote} dir="auto">{item.text}</p> :
      <p>This clears all memories and turns off memory sharing in this browser.</p>}
    <div className={css.actions}>
      <button type="button" onClick={cancel}>Cancel</button>
      <button type="button" onClick={remove}>{item ? "Forget" : "Forget all"}</button>
    </div>
  </div>;
}

function MemoryContents({ memory }: { memory: Memory }) {
  const { pending, items, cancel } = memory;
  const [selected, select] = useState<MemoryItem>();
  const [removing, remove] = useState(false);
  const [feedback, notify] = useState("");
  const reset = () => { cancel(); select(undefined); remove(false); };
  function finish(success: boolean, text: string) {
    if (success) { reset(); notify(text); }
  }
  if (pending?.kind === "add") return <>
    <ReviewNote initial={pending.text} commit={value => memory.confirm(value)} cancel={cancel}/>
    <p className="sl-note">Say “Save it” to remember this in your browser. {memory.sharing || memory.shareHome ?
      "Your memory sharing choices will apply to this note." : "Sharing is off. You can turn it on after saving."}</p>
  </>;
  if (pending?.kind === "remove" || pending?.kind === "clear")
    return <ConfirmRemoval item={pending.kind === "remove" ? pending.item : undefined}
      remove={() => memory.confirm()} cancel={cancel}/>;
  if (removing && selected) return <ConfirmRemoval item={selected}
    remove={() => finish(memory.remove(selected), "Memory removed.")} cancel={reset}/>;
  if (selected) return <ReviewNote existing initial={selected.text} cancel={reset}
    forget={() => remove(true)} commit={value => finish(memory.edit(selected, value), "Memory updated.")}/>;
  const choosing = pending?.kind === "choose";
  const list = choosing ? pending.items : items;
  if (!list.length) return <div className={css.empty}>
    <Brain aria-hidden size={27} strokeWidth={1.45}/>
    <strong>What should I remember?</strong>
    <p>Hold to speak and say “Remember that I like street photography.”</p>
    <p className="sl-note">You’ll review each memory before it’s saved in this browser. Sharing starts off.</p>
  </div>;
  return <>
    <div className={css.header}>
      <h3>{choosing ? "Which one should I forget?" : list.length + (list.length === 1 ? " memory" : " memories")}</h3>
      {choosing && <button type="button" onClick={reset}>Cancel</button>}
    </div>
    <div className="sl-group">
      {list.map(item => <button key={item.id} type="button" className="sl-item"
        onClick={() => { select(item); remove(choosing); notify(""); }}>
        <span className={"sl-item-label " + css.note} dir="auto">{item.text}</span>
        <ChevronRight size={16} aria-hidden className="sl-chevron"/>
      </button>)}
    </div>
    {!choosing && <>
      <p className="sl-note">Stored in this browser. Say “Remember that…” to add another.</p>
      <RecallOptions memory={memory}/>
      <button type="button" className={css.clear} onClick={() => memory.command("Forget all memories")}>Forget all memories</button>
    </>}
    {feedback && <span role="status" className="sl-note">{feedback}</span>}
  </>;
}

export function MemoryPanel() {
  const { memory } = useHost();
  // A second spoken instruction replaces the draft without saving the first.
  return <>
    {memory.error && <p role="alert" className="sl-note">{memory.error}</p>}
    <MemoryContents key={JSON.stringify(memory.pending) ?? "list"} memory={memory}/>
  </>;
}
