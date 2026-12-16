import { defineComponent, useIsStreaming, useStateField } from "@openuidev/react-lang";
import { Check, ListFilter } from "lucide-react";
import { useId } from "react";
import { z } from "zod";
import { comparisonFields } from "./choice-state";
import { photoFields, sourcedPhoto } from "./visuals";

const line = (limit: number) => z.string().trim().min(1).max(limit);
const option = z.object({ name: line(64), note: line(80).optional() });
const illustrated = option.extend(photoFields);
const value = z.union([line(90), z.number().finite()]);
const row = z.object({ label: line(40), left: value, right: value, unit: line(16).optional() });
const numbers = new Intl.NumberFormat("en", { maximumSignificantDigits: 15 });
const rupees = new Intl.NumberFormat("en-IN", { maximumSignificantDigits: 15 });

function readout(value: string | number, unit?: string) {
  if (typeof value === "string") return value;
  const number = numbers.format(value);
  if (!unit) return number;
  if (/^\p{Sc}$/u.test(unit)) {
    const amount = (unit === "₹" ? rupees : numbers).format(Math.abs(value));
    return (value < 0 ? "−" : "") + unit + amount;
  }
  return number + (/^[%°]/.test(unit) ? "" : " ") + unit;
}

// Draw bars from a shared zero for two measurements of the same quantity.
// A textual answer or a negative reading has no meaningful length here.
function extent({ left, right, unit }: z.infer<typeof row>) {
  if (typeof left !== "number" || typeof right !== "number" || left < 0 || right < 0 ||
      /°|celsius|fahrenheit/i.test(unit || "")) return 0;
  return Math.max(left, right);
}

// Never infer a number from a textual quote such as "from $20". Percentages
// share a scale, so subtraction gives points, not relative growth.
export function difference(value: string | number, base: string | number, unit?: string) {
  if (typeof value !== "number" || typeof base !== "number") return;
  const delta = value - base;
  if (!Number.isFinite(delta) || delta === 0) return;
  const amount = Number(Math.abs(delta).toPrecision(12));
  return (delta < 0 ? "−" : "+") + readout(amount, unit === "%" ? "pp" : unit);
}

export const Compare = defineComponent({
  name: "Compare",
  description: "Side by side comparison of two named options. Note is a short distinction. In each row use two numbers with one shared unit for scaled bars, or two short strings with their own units. Use only grounded values.",
  props: z.object({ left: illustrated, right: illustrated, rows: z.array(row).min(1).max(5) }),
  component: function Comparison({ props }) {
    const streaming = useIsStreaming();
    const id = useId();
    const options = [props.left, props.right].flatMap(item => {
      const label = option.safeParse(item);
      return label.success ? [{ ...label.data, photo: streaming ? null : sourcedPhoto(item) }] : [];
    });
    const fields = comparisonFields(options[0]?.name ?? "", options[1]?.name ?? "");
    const { value: selected, setValue: setBaseline } = useStateField(fields.baseline, "");
    const { value: filtered, setValue: filter } = useStateField(fields.filter, false);
    if (options.length !== 2) return streaming ? null : <p role="status">Both names are needed for a comparison.</p>;
    const baseline = selected === options[0].name ? 0 : selected === options[1].name ? 1 : null;
    const differences = filtered === true;
    const rows = Array.isArray(props.rows) ? props.rows.slice(0, 5).flatMap((item, index) => {
      const parsed = row.safeParse(item);
      return parsed.success ? [{ ...parsed.data, index }] : [];
    }) : [];
    const canFilter = !streaming && rows.some(r => r.left === r.right) && rows.some(r => r.left !== r.right);
    const deltas = rows.map(({ left, right, unit }) =>
      baseline === 1 ? difference(left, right, unit) : difference(right, left, unit));
    const canCompare = !streaming && options[0].name !== options[1].name && deltas.some(Boolean);
    // Keep the titles aligned even when only one photograph is available.
    const showPictures = options.every(item => item.photo);
    return <div className="sl-comparison">
      <table aria-label={options[0].name + " versus " + options[1].name}>
        <thead><tr>{options.map(({ name, note, photo }, i) =>
          <th key={i} scope="col" id={id + "-option-" + i}>
            {showPictures && photo}
            {canCompare ? <button type="button" className="sl-baseline"
              aria-pressed={baseline === i} aria-label={`Use ${name} as baseline`}
              title={baseline === i ? "Clear baseline" : `Show differences from ${name}`}
              onClick={() => setBaseline(baseline === i ? "" : name)}>
              <Check className="sl-choice" size={18} strokeWidth={3} aria-hidden/>
              <bdi>{name}</bdi>
            </button> : <bdi>{name}</bdi>}
            {note && <small dir="auto">{note}</small>}
          </th>)}
        </tr></thead>
        {rows.map((item, index) => {
          const labelId = id + "-measure-" + item.index;
          const max = extent(item);
          if (canFilter && differences && item.left === item.right) return null;
          const delta = canCompare && baseline !== null && deltas[index];
          return <tbody key={item.index}>
            <tr><th colSpan={2} scope="rowgroup" id={labelId}>{item.label}</th></tr>
            <tr>{[item.left, item.right].map((value, i) =>
              <td key={i} headers={id + "-option-" + i + " " + labelId}>
                <bdi>{readout(value, item.unit)}</bdi>
                {delta && i !== baseline && <small className="sl-delta"><bdi>{delta}</bdi></small>}
                {max > 0 && typeof value === "number" &&
                  <span aria-hidden="true"><i style={{ width: (value / max * 100) + "%" }}/></span>}
              </td>)}
            </tr>
          </tbody>;
        })}
      </table>
      {canCompare && <span className="sl-sr" role="status">
        {baseline !== null && [options[1 - baseline].name + " compared with " + options[baseline].name,
          ...rows.flatMap(({ label }, i) => deltas[i] ? [label + " " + deltas[i]] : []),
        ].join(", ")}
      </span>}
      {!streaming && !rows.length && <p role="status">No comparable values available.</p>}
      {canFilter && <button type="button" aria-pressed={differences} onClick={() => filter(!differences)}>
        <ListFilter size={16} aria-hidden/>Differences only
      </button>}
    </div>;
  },
});
