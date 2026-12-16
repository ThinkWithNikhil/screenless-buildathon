import { useState } from "react";
import { ChevronRight, RefreshCw, Sunrise } from "lucide-react";
import type { BackgroundSettings } from "@/server/background-types";
import { AppMark } from "@/connections/app-mark";
import { useHost } from "./context";
import { keys, readTopics, sourceNames, useBackground, version, type Source } from "./home-prepared";
import css from "./personal-context.module.css";

type Props = { proposal?: { topic: string; cadence: BackgroundSettings["cadence"] } };

export function BackgroundSettingsPanel({ proposal }: Props) {
  const { owner } = useHost();
  return <BackgroundControls key={JSON.stringify([owner, proposal])} proposal={proposal}/>;
}

function BackgroundControls({ proposal }: Props) {
  const { settings: { prefs }, connections, owner, open, integrations } = useHost();
  const { data, load, failed, saving } = useBackground();
  const active = data?.settings, snapshot = data?.snapshot;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [draft, edit] = useState<BackgroundSettings>();
  const [original, remember] = useState("");
  const current = data?.revision ?? JSON.stringify(active);
  const changed = !!draft && original !== current;
  const [topics, update] = useState("");
  const [message, report] = useState("");
  const [removing, confirm] = useState(false);
  const account = (key: Source) => integrations && prefs.tools.composio && connections.enabled && connections.owner === owner &&
    !connections.error && !connections.homeError && connections.disconnecting !== key &&
    connections.accounts.find(app => app.toolkit === key && app.home && app.connected && !app.error &&
      app.accountVersion && version.test(app.accountVersion) && (app.accountCount ?? 1) === 1);
  const available = keys.filter(key => account(key) || draft?.sources[key]);
  const included = proposal && active?.topics.some(topic => topic.toLowerCase() === proposal.topic.toLowerCase());
  const follow = proposal && !included;
  const state = failed && !data ? "Unavailable" : !data ? "Checking…" : follow ? "Review" : !active ? "Off" : active.enabled ? "On" : "Paused";
  async function save(changes: BackgroundSettings | { remove: true }, note: string) {
    report("");
    if (await load?.(changes)) {
      edit(undefined);
      confirm(false);
      report(note);
    } else report("Couldn’t save. Your changes weren’t confirmed. Please retry.");
  }
  function submit() {
    if (!draft) return;
    const terms = readTopics(topics);
    if (!terms) return report("Use up to three plain topics, each 52 characters or fewer.");
    if (!terms.length && !Object.keys(draft.sources).length) return report("Choose a source or add a public topic first.");
    if (keys.some(key => {
      const entry = account(key);
      return draft.sources[key] && (!entry || entry.accountVersion !== draft.sources[key]);
    })) return report("Remove any unavailable sources before saving.");
    void save({ ...draft, enabled: true, timezone, topics: terms },
      active?.enabled ? "Changes saved." : "Background preparation is on.");
  }
  return <div className="sl-group">
    <button type="button" className="sl-item" disabled={!load || saving || (!data && !failed)} aria-expanded={!!draft}
      onClick={() => {
        if (!data) { void load?.(); return; }
        report(""); confirm(false); remember(current);
        const suggested = [...(active?.topics ?? [])];
        if (follow) suggested.push(proposal.topic);
        if (suggested.length > 3) report("Remove a topic before adding another. You can follow up to three.");
        update(suggested.join(", "));
        edit(draft && !changed ? undefined : active ?? { enabled: false, timezone, cadence: proposal?.cadence ?? "daily", topics: [], sources: {} });
      }}>
      <span className="sl-badge"><Sunrise size={18} aria-hidden/></span>
      <span className="sl-item-label">{proposal ? proposal.topic : "Prepare Home"}<small>
        {proposal ? included ? "Manage this topic on Home" : "Review a public topic for Home" : "Choose what Screenless can check while you’re away."}
      </small></span>
      <span className="sl-meta">{state}</span>{failed && !data ? <RefreshCw size={16}/> : <ChevronRight className={css.arrow} size={16}/>}
    </button>
    {changed && data && <p className="sl-note sl-prepared-status" role="status">Your settings changed. Reopen Prepare Home to review them.</p>}
    {failed && !data && <p className="sl-note sl-prepared-status" role="status">Requires a signed-in account and an online connection. Select Prepare Home to retry.</p>}
    {draft && !changed && <div className={css.editor} role="group" aria-label="Prepare Home">
      <p className="sl-note">Screenless checks only the sources you select, even when closed. It stores previews on your account.
        Public topics may go to Wikipedia, Crossref and AI services. Local memories stay on this device.</p>
      {snapshot && <p className="sl-note">Last prepared {new Date(snapshot.preparedAt).toLocaleString()}.
        {snapshot.changes > 0 && ` ${snapshot.changes} ${snapshot.changes === 1 ? "change" : "changes"} since the previous check.`}</p>}
      {data?.issue && <p role="status" className="sl-note">
        {data.issue === "reconnect" ? "Check your connected accounts." : "Some sources couldn’t refresh."}</p>}
      {!!available.length && <div className="sl-group">{available.map(key => {
        const entry = account(key), checked = !!draft.sources[key];
        const enabled = entry && (!checked || entry.accountVersion === draft.sources[key]);
        return <button key={key} className="sl-item" role="switch" aria-checked={checked} type="button"
          disabled={saving || (!checked && !enabled)} onClick={() => {
            const sources = { ...draft.sources };
            if (checked) delete sources[key];
            else if (entry) sources[key] = entry.accountVersion;
            edit({ ...draft, sources });
          }}>
          <AppMark toolkit={key} size={19}/><span className="sl-item-label">{sourceNames[key]}
            {!enabled ? <small>Unavailable · Remove to continue</small> : key === "gmail" ? <small>Unread count only</small> : null}
          </span><span className="sl-switch" aria-hidden/>
        </button>;
      })}</div>}
      {!available.length && integrations && <button type="button" className="sl-action" onClick={() => open("accounts")}>Manage apps</button>}
      <label>Public topics
        <input type="text" autoComplete="off" value={topics} maxLength={160} placeholder="Up to 3, separated by commas"
          disabled={saving} onChange={e => update(e.target.value)}/>
      </label>
      {proposal && active && active.cadence !== proposal.cadence && <p className="sl-note">Your existing schedule applies to all topics and apps.</p>}
      <label className="sl-language">Prepare
        <select value={draft.cadence} disabled={saving} onChange={event => edit({ ...draft,
          cadence: event.target.value === "weekends" ? "weekends" : "daily" })}>
          <option value="daily">Every day</option><option value="weekends">On weekends</option>
        </select>
      </label>
      <p className="sl-note">Checks run between 6 am and 10 pm in {(active?.timezone || timezone).replaceAll("_", " ")}.
        {active && active.timezone !== timezone && ` Saving will use ${timezone.replaceAll("_", " ")} instead.`}
        {" "}One topic per day. After 30 inactive days checks pause. After 90 days stored data is deleted.</p>
      {active && <div className={css.actions}>
        <button type="button" disabled={saving} onClick={() => removing ?
          void save({ remove: true }, "Stored topics, permissions and previews removed.") : confirm(true)}>
          {removing ? "Confirm removal" : "Remove stored data"}
        </button>
        {active.enabled && <button type="button" disabled={saving} onClick={() => void save(
          { ...active, enabled: false }, "Paused. Stored previews cleared.")}>Pause</button>}
      </div>}
      <div className={css.actions}>
        <button type="button" disabled={saving} onClick={() => { edit(undefined); report(""); }}>Cancel</button>
        <button className="sl-action" type="button" disabled={saving} onClick={submit}>
          {saving ? "Saving…" : active?.enabled ? "Save changes" : active ? "Save & resume" : "Turn on"}
        </button>
      </div>
    </div>}
    {message && <p className="sl-note sl-prepared-status" role="status">{message}</p>}
  </div>;
}
