import { useLayoutEffect, useMemo, useRef } from "react";
import { preparedAccounts, useBackground } from "./home-prepared";
import { attention } from "./attention";
import { forecastPriority } from "./forecast-priority";
import { AttentionHome } from "./attention-home";
import { HomeBrief } from "./home-brief";
import { homeMemory, type HomeMemory } from "./home-memory";
import { briefing, composeHome, forecastCue, nextAppointment } from "./home-plan";
import { useHost } from "./context";
import { glances, homeLayout } from "./glances";
import { ActiveTimer, AppGlances, NowPlaying, Resume, SavedGlance, useMinute, Welcome } from "./home";
import { LocalWeather, useLocalWeather } from "./local-weather";
import { useFrameSize } from "./use-frame-size";

type Tile = ReturnType<typeof glances>[number];

function key(tile: Tile) {
  return tile.kind === "apps" ? "app-" + tile.apps[0].id : tile.kind;
}

function GlanceTile({ tile, weather, memory, now, alone }: {
  tile: Tile; weather: ReturnType<typeof useLocalWeather>; memory: HomeMemory; now: Date | null; alone: boolean;
}) {
  switch (tile.kind) {
    case "brief": return now && <HomeBrief brief={tile.brief} now={now} alone={alone}
      weather={forecastCue(weather.data, tile.brief, now)}/>;
    case "timer": return <ActiveTimer/>;
    case "audio": return <NowPlaying/>;
    case "weather": return <LocalWeather weather={weather}/>;
    case "continue": return <Resume {...tile}/>;
    case "saved": return memory.saved && <SavedGlance selection={memory.saved}/>;
    case "apps": return <AppGlances apps={tile.apps}/>;
  }
}

export function HomeGrid() {
  const host = useHost();
  const { root, size } = useFrameSize();
  const now = useMinute();
  const { owner, settings, saved, workspace, spaces, timers, connections } = host;
  const interest = host.localTopic ?? settings.prefs.personalContext?.likes;
  // Timers update the host every second. Keep ranking large imports out of that path.
  const local = useMemo(() => homeMemory({
    owner, saved: { owner: saved.owner, items: saved.items }, settings: { prefs: { personalContext: { likes: interest } } },
    workspace: { recent: workspace.recent }, spaces: { entries: spaces?.entries ?? [] },
  }, now ?? new Date(0)), [now, owner, interest, saved.items, saved.owner, workspace.recent, spaces?.entries]);
  const tiles = glances(host, local);
  const timer = settings.prefs.widgets.timers
    ? timers.items.find(t => t.status === "running") ?? timers.items.find(t => t.status === "paused") : undefined;
  const sources = tiles.flatMap(t => t.kind === "apps" ? t.apps : []);
  const next = now ? nextAppointment(sources, +now, connections.updatedAt, connections.error) : undefined;
  const brief = now && briefing(now, next, timer, local.interest, local);
  const prepared = useBackground();
  const desk = !!(brief && settings.ready);
  const layout = desk ? undefined : brief ? composeHome(tiles, size, brief, local) : homeLayout(tiles, size);
  const items = now && desk ? attention(host, now, local, preparedAccounts(host, prepared.data, +now)) : [];
  const support = tiles.find(t => t.kind === "timer") ?? tiles.find(t => t.kind === "audio") ?? tiles.find(t => t.kind === "weather");
  // The forecast can still inform a scheduled activity while audio is playing.
  const city = tiles.find(tile => tile.kind === "weather")?.city;
  const weather = useLocalWeather(owner, city);
  const insight = now && desk ? forecastPriority(weather.data, +now) : undefined;
  if (insight) items.splice(items.filter(item => item.score >= insight.score).length, 0, insight);
  const order = layout?.tiles.map(key).join(",");
  const positions = useRef<{ size: typeof size; rects: Map<string, DOMRect> } | null>(null);

  // When a timer finishes or app data arrives, existing cards keep their
  // identity. Never measure on timer ticks, speech updates or steady refreshes.
  useLayoutEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const cells = Array.from(root.current!.querySelectorAll<HTMLElement>(".sl-home-cell"));
    const next = new Map(cells.map(el => [el.dataset.glance!, el.getBoundingClientRect()]));
    const from = positions.current;
    positions.current = { size, rects: next };
    if (from?.size !== size) return;
    const motions: Animation[] = [];
    for (const cell of cells) {
      const id = cell.dataset.glance!;
      const previous = from.rects.get(id);
      const current = next.get(id)!;
      if (!previous) continue;
      const x = previous.left - current.left + (previous.width - current.width) / 2;
      const y = previous.top - current.top + (previous.height - current.height) / 2;
      const distance = Math.hypot(x, y);
      if (distance < 1) continue;
      // A new row may already occupy the old position. Move only within
      // this cell's half of the smallest gutter, even during a full reorder.
      const shift = Math.min(1, 3 / distance);
      motions.push(cell.animate([
        { translate: x * shift + "px " + y * shift + "px", scale: ".985" },
        { translate: "0 0", scale: "1" },
      ], { duration: 200, easing: "cubic-bezier(.2,.78,.24,1)" }));
    }
    return () => { for (const motion of motions) motion.cancel(); };
  }, [root, order, size]);

  return <div className="sl-home sl-home-grid" ref={root}>
    {now && brief && desk ?
      <AttentionHome supportKind={support?.kind} key={JSON.stringify([owner, brief.date])} brief={brief} now={+now} items={items}
        forecast={forecastCue(weather.data, brief, now)}
        supporting={support && <GlanceTile tile={support} weather={weather} memory={local} now={now} alone={false}/>}/> :
      layout ? <div className="sl-home-cells" style={{
      maxWidth: layout.maxWidth, height: layout.height,
      gridTemplateRows: layout.rows.map(min => `minmax(${min}px,1fr)`).join(" "),
    }}>
      {layout.tiles.map((tile, index) =>
        <div key={key(tile)} data-glance={key(tile)} data-countdown={tile.kind === "brief" && !!tile.brief.timer || undefined} className="sl-home-cell"
          style={{ gridColumn: "span " + layout.spans[index] }}>
          <GlanceTile tile={tile} weather={weather} now={now} memory={local} alone={layout.tiles.length === 1}/>
        </div>)}
    </div> : <Welcome/>}
  </div>;
}
