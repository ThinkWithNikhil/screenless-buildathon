import { defineComponent, useIsStreaming, useStateField } from "@openuidev/react-lang";
import { ArrowUpRight, Bus, Check, Plane, TrainFront } from "lucide-react";
import { z } from "zod";
import { publicLink } from "./tools/visual-search";
import { travelChoice, travelField } from "./choice-state";

const line = (limit: number) => z.string().trim().min(1).max(limit);
const mode = z.enum(["flight", "train", "bus"]);
const option = z.object({ label: line(64), detail: line(140).optional(), fare: line(40).optional() });
const route = z.object({ mode, from: line(60), to: line(60) });

export const TravelOptions = defineComponent({
  name: "TravelOptions",
  description: "One route with 1–6 departures or dated quotes. Use short endpoints, a label per option, detail for operator/time/stops, fare including currency and a verified source URL. Omit unknowns. Duration is shared.",
  props: route.extend({
    options: z.array(option.extend({ url: line(4096).optional() })).min(1).max(6),
    duration: line(42).optional(),
  }),
  component: function Departures({ props }) {
    const streaming = useIsStreaming();
    const path = route.safeParse(props);
    // Keep the preference with this route, so a follow-up can refer to the
    // selected departure. Visiting the provider never changes that choice.
    const field = path.success ? travelField(path.data) : "";
    const { value: selected, setValue } = useStateField(field, "");
    const rows = Array.isArray(props.options) ? props.options.slice(0, 6).flatMap(value => {
      const row = option.safeParse(value);
      return row.success ? [{ ...row.data, source: streaming ? undefined : publicLink(value.url) }] : [];
    }) : [];
    if (!path.success || !rows.length) return streaming ? null :
      <p role="status">No complete travel options were available.</p>;
    const { from, to, mode } = path.data;
    const duration = line(42).safeParse(props.duration);
    const Icon = { flight: Plane, train: TrainFront, bus: Bus }[mode];
    const codes = [from, to].every(name => /^[A-Z]{2,4}$/.test(name));
    return <div className="sl-travel">
      <div className="sl-route" role="img" aria-label={[mode, from + " to " + to, duration.data].filter(Boolean).join(", ")} data-codes={codes}>
        <strong dir="auto">{from}</strong>
        <div className="sl-route-leg">
          <span className="sl-route-arc" data-mode={mode} aria-hidden>
            <svg viewBox="0 0 200 36" preserveAspectRatio="none">
              <path d={mode === "flight" ? "M4 31Q100 -17 196 31" : "M4 7H196"} fill="none"
                stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 4" vectorEffect="non-scaling-stroke"/>
            </svg>
            <Icon size={24} strokeWidth={1.7}/>
          </span>
          {duration.success && <small dir="auto">{duration.data}</small>}
        </div>
        <strong dir="auto">{to}</strong>
      </div>
      <ul>{rows.map(({ label, detail, fare, source }, i) => {
        const pick = travelChoice(i, { label, detail, fare });
        const info = <>
          <span><bdi>{label}</bdi>{detail && <small dir="auto">{detail}</small>}</span>
          {fare && <strong dir="auto">{fare}</strong>}
        </>;
        if (rows.length > 1 && !streaming) return <li key={i}>
          <div className="sl-departure">
            <button type="button" aria-pressed={selected === pick}
              onClick={() => setValue(selected === pick ? "" : pick)}>
              <Check className="sl-choice" size={18} strokeWidth={3} aria-hidden/>{info}
            </button>
            {source && <a href={source.href} rel="noopener noreferrer" target="_blank"
              aria-label={`Source for ${label} on ${source.hostname}`} title={source.hostname}>
              <ArrowUpRight size={17} aria-hidden/>
            </a>}
          </div>
        </li>;
        return <li key={i}>{source ?
          <a href={source.href} rel="noopener noreferrer" target="_blank" title={source.hostname}>
            {info}<ArrowUpRight size={16} aria-hidden/>
          </a> :
          <div>{info}</div>}
        </li>;
      })}</ul>
    </div>;
  },
});
