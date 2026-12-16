import { isElementNode, type ElementNode } from "@openuidev/lang-core";

export function cleanLine(text: unknown) {
  if (typeof text !== "string" || /(?:\broot\s*=|\b(?:Col|Scene|ControlPanel|Title|Text|Video|PlanForm|TravelOptions|Recipe|Readout)\s*\(|https?:\/\/|<[^>]+>|\x60\x60\x60)/i.test(text)) return;
  const line = text.trim().replace(/\s+/g, " ");
  if (line.length <= 2400) return line || undefined;
  const excerpt = line.slice(0, 2399).replace(/[\uD800-\uDBFF]$/, "");
  const end = excerpt.replace(/\s+\S*$/, "");
  return (end.length > 2000 ? end : excerpt) + "…";
}

// Keep the same order as the visible card. Do not read source links,
// alt text, ingredient disclosures or inferred claims about the best fare.
function guideLine(node: ElementNode, explicit: boolean) {
  const p = node.props;
  if (node.typeName === "Readout") {
    const result = cleanLine(typeof p.value === "number" && Number.isFinite(p.value) ? String(p.value) : p.value);
    if (result) return [result, cleanLine(p.caption)].filter(Boolean).join(". ");
  }
  if (node.typeName === "TravelOptions" && Array.isArray(p.options)) {
    const origin = cleanLine(p.from), destination = cleanLine(p.to);
    if (!origin || !destination) return;
    const options = p.options.slice(0, explicit ? 6 : 1).flatMap(row => {
      const label = cleanLine(row?.label);
      return label ? [[label, cleanLine(row.detail), cleanLine(row.fare)].filter(Boolean).join(", ")] : [];
    });
    if (options.length) return [origin + " to " + destination, cleanLine(p.duration), ...options].filter(Boolean).join(". ");
  }
  if (node.typeName === "Recipe" && Array.isArray(p.steps) && p.steps.length &&
      Array.isArray(p.ingredients) && p.ingredients.length) {
    const facts = [cleanLine(p.time), cleanLine(p.servings)].filter(Boolean).join(", ");
    const steps = p.steps.slice(0, explicit ? 16 : 1).map(cleanLine);
    if (steps.every(Boolean)) return [facts, steps.join(" ")].filter(Boolean).join(". ");
  }
}

// Never scrape a card's DOM. Forms, bindings, tools, code and hidden branches
// may contain private data or instructions that don't belong in an answer.
export function spokenLine(root: ElementNode | null, explicitRead = false): string | undefined {
  if (root?.typeName !== "Col" || root.partial || !Array.isArray(root.props.children)) return;
  const items = root.props.children.filter(isElementNode);
  const scene = items.filter(item => item.typeName === "Scene");
  const summary = scene.length === 1 && !scene[0].hasDynamicProps && !scene[0].partial
    ? cleanLine(scene[0].props.spokenSummary) : undefined;
  if (summary && !explicitRead) return summary;
  const lines: string[] = [];
  for (const node of items) {
    if (node.partial || node.hasDynamicProps) continue;
    const value = node.typeName === "Spotlight" ? node.props.summary :
      node.typeName === "Text" || (explicitRead && node.typeName === "Title") ? node.props.text : guideLine(node, explicitRead);
    const line = cleanLine(value);
    if (line && !lines.includes(line)) lines.push(line);
    if (lines.length >= (explicitRead ? 16 : 1)) break;
  }
  return cleanLine(lines.map((line, index) =>
    index === lines.length - 1 || /[.!?…。！？]$/.test(line) ? line : line + "."
  ).join(" ")) ?? summary;
}
