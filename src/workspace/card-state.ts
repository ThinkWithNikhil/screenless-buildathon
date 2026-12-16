import { isElementNode, type ElementNode, type ParseResult } from "@openuidev/lang-core";
import { comparisonFields, photoChoice, photoField, travelChoice, travelField } from "../lib/choice-state";
import { publicLink, publicPhoto } from "../lib/tools/visual-search";
import { planField, planKey, planSchema } from "../lib/plan-state";

type Fields = Record<string, unknown>;

// Plan forms keep their unsent drafts alongside the renderer's local state.
// Only a deliberate form submission may turn their values into a request.
export function sharedFields(state?: Fields) {
  if (!state) return;
  const fields = Object.entries(state).filter(([key]) => !key.startsWith(planKey));
  return fields.length ? Object.fromEntries(fields) : undefined;
}

// useStateField stores {value, componentType} while older snapshots can hold
// primitives. Revalidate the exact offered value in both programs before
// reusing it. A caption or headline correction leaves the choices alone.
type Choice = { key: string; identity: string; values: (string | boolean)[] };
const label = (value: unknown) => typeof value === "string" ? value.trim() : "";
function selections({ typeName, props, hasDynamicProps }: ElementNode): Choice[] {
  if (hasDynamicProps) return [];
  if (typeName === "Compare" && Array.isArray(props.rows)) {
    const names = [props.left, props.right].map(option =>
      option && typeof option === "object" && "name" in option ? label(option.name) : "");
    if (!names[0] || !names[1] || names[0] === names[1]) return [];
    const { baseline, filter } = comparisonFields(names[0], names[1]);
    const identity = JSON.stringify(names);
    const rows = props.rows.slice(0, 5).filter(row => label(row?.label));
    const choices: Choice[] = [];
    if (rows.some(({ left, right }) => typeof left === "number" && typeof right === "number" &&
        Number.isFinite(left - right) && left !== right))
      choices.push({ key: baseline, identity, values: names });
    if (rows.some(r => r.left === r.right) && rows.some(r => r.left !== r.right))
      choices.push({ key: filter, identity, values: [true, false] });
    return choices;
  }
  if (typeName === "PhotoStory" && Array.isArray(props.images)) {
    const seen = new Set<string>();
    const frames = props.images.slice(0, 5).flatMap(frame => {
      const alt = label(frame?.alt);
      if (!alt || !publicPhoto(frame.imageUrl) || !publicLink(frame.pageUrl) || seen.has(frame.imageUrl)) return [];
      seen.add(frame.imageUrl);
      return [[alt, frame.imageUrl, frame.pageUrl]];
    });
    if (frames.length > 1) return [{ key: photoField(frames[0][0]), identity: JSON.stringify(frames),
      values: frames.map(([alt], i) => photoChoice(i, alt)) }];
  }
  if (typeName === "TravelOptions" && Array.isArray(props.options)) {
    const route = { mode: label(props.mode), from: label(props.from), to: label(props.to) };
    const options = props.options.slice(0, 6).map(item => ({
      label: label(item?.label), detail: label(item?.detail), fare: label(item?.fare), url: label(item?.url),
    }));
    if (route.from && route.to && options.length > 1 && options.every(item => item.label))
      return [{ key: travelField(route), identity: JSON.stringify([route, options]),
        values: options.map((item, i) => travelChoice(i, item)) }];
  }
  return [];
}

function controls(root: ElementNode | null) {
  const bindings = new Map<string, ElementNode | Choice | null>();
  function visit(node: unknown, depth = 0) {
    if (depth > 12) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
    } else if (isElementNode(node)) {
      const { typeName, props } = node;
      if (typeName === "PlanForm") {
        const plan = planSchema.safeParse(props);
        if (plan.success) {
          const key = planField(plan.data);
          bindings.set(key, bindings.has(key) ? null : node);
        }
        return;
      }
      for (const choice of selections(node))
        bindings.set(choice.key, bindings.has(choice.key) ? null : choice);
      const field = typeName === "Checkbox" ? props.checked : props.value;
      if (field && typeof field === "object" && "k" in field && field.k === "StateRef" &&
          "n" in field && typeof field.n === "string" && field.n.startsWith("$")) {
        // Two controls with the same binding may have different constraints.
        bindings.set(field.n, bindings.has(field.n) ? null : node);
      }
      visit(typeName === "Mosaic" ? props.cards : props.children, depth + 1);
    }
  }
  visit(root);
  return bindings;
}

function accepts({ typeName, props }: ElementNode, value: unknown) {
  if (typeName === "Checkbox") return typeof value === "boolean";
  if (typeName === "Slider") {
    const { min, max, step = 1 } = props;
    if (typeof min !== "number" || typeof max !== "number" || typeof step !== "number" ||
        typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || !(step > 0)) return false;
    const steps = (value - min) / step;
    return Math.abs(steps - Math.round(steps)) < 1e-8;
  }
  if (["Select", "RadioGroup", "SegmentedControl"].includes(typeName))
    return typeof value === "string" && Array.isArray(props.options) &&
      props.options.some(option => (typeof option === "string" ? option : option?.value) === value);
  return false;
}

// A new program can recycle a variable for an unrelated purpose. Keep an
// edit only on the same visible control with a compatible value. A changed
// default in the new answer wins, so a requested correction takes effect.
export function compatibleEdits(state: Fields, before: ParseResult, after: ParseResult) {
  const previous = controls(before.root);
  const next = controls(after.root);
  const entries = Object.entries(state).filter(([key, value]) => {
    const old = previous.get(key), control = next.get(key);
    if (!old || !control) return false;
    if ("values" in old || "values" in control) {
      const current = value && typeof value === "object" && "value" in value ? value.value : value;
      return "values" in old && "values" in control && old.identity === control.identity &&
        (typeof current === "string" || typeof current === "boolean") &&
        old.values.includes(current) && control.values.includes(current);
    }
    // Draft picks are ordinals. Preserve them across a heading or size
    // correction only when the complete underlying form is unchanged.
    if (key.startsWith(planKey))
      return JSON.stringify(old.props) === JSON.stringify(control.props);
    return control.typeName === old.typeName &&
      control.props.label === old.props.label && control.props.unit === old.props.unit &&
      before.stateDeclarations[key] === after.stateDeclarations[key] &&
      accepts(old, value) && accepts(control, value);
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}
