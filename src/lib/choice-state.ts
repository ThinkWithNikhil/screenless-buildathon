// Keep follow-up context readable. Never store a source or CDN address as the
// selection. Only the local compatibility check needs to compare those URLs.
export function comparisonFields(left: string, right: string) {
  const pair = left + " vs " + right;
  return { baseline: "Baseline · " + pair, filter: "Differences only · " + pair };
}

export function photoField(first: string) {
  return "Selected photo · " + first.slice(0, 64);
}

export function photoChoice(index: number, alt: string) {
  return (index + 1) + " · " + alt;
}

export function travelField({ mode, from, to }: { mode: string; from: string; to: string }) {
  return `Selected ${mode} from ${from} to ${to}`;
}

export function travelChoice(index: number, { label, detail, fare }: { label: string; detail?: string; fare?: string }) {
  return [index + 1, label, detail, fare].filter(Boolean).join(" · ");
}
