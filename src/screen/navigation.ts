import type { Section } from "@/lib/library";
import { isSwiggyName } from "@/lib/swiggy";

const panels = new Map<string, Section>([
  ["settings", "settings"], ["voice settings", "voice"], ["tools", "tools"],
  ["connected apps", "accounts"], ["app gallery", "accounts"], ["connections", "accounts"],
  ["saved items", "saved"], ["saved", "saved"], ["recent spaces", "history"],
  ["timers", "timers"], ["ambient sounds", "sounds"], ["widgets", "widgets"],
  ["moon phase", "moon"], ["calendar browser", "calendar"],
]);
const ordinal = ["first", "second", "third", "fourth", "fifth", "sixth"];

type Navigation = { panel: Section; app?: string } | { card: number } | "home" | "board" | "stack";

// A request for content can also specify how to place it. Do not turn
// "find a hotel next to the park" into a request for two readers.
export function wantsPair(question: string) {
  const text = question.toLowerCase().replace(/[-\s]+/g, " ");
  return !/\b(?:don't|don’t|do not|without)\b/.test(text) &&
    /\b(?:(?:alongside|next to|beside) (?:this|that|it|the (?:first|other|original) (?:one|card))|(?:keep|leave) (?:both|this|that|the original)(?: cards?)? (?:visible|open|on screen)|(?:cards|them|both) side by side)\b/.test(text);
}

// Local routing is deliberately limited to navigation. Never intercept a
// compound instruction, a question about personal data or a proposed action.
export function navigation(text: string, count: number, active: number): Navigation | undefined {
  const command = text.toLowerCase().trim().replace(/[.!?,]+$/, "")
    .replace(/^please,? /, "").replace(/,? please$/, "").replace(/\s+/g, " ");
  if (/^(?:go|return|take me)(?: back)? home$/.test(command)) return "home";
  const name = command.match(/^(?:open|show|go to)(?: me)?(?: my| the)? (.+)$/)?.[1] ?? "";
  if (isSwiggyName(name)) return { panel: "accounts", app: name };
  const panel = panels.get(name);
  if (panel) return { panel };
  if (!count) return;
  if (/^(?:stack|fold) (?:the |my |these |all )?cards$/.test(command)) return "stack";
  if (/^(?:show (?:all|both) cards|show (?:them|both|(?:the |my |these )?cards) side by side|return to (?:the )?board|back to (?:the )?board)$/.test(command)) return "board";
  const card = command.match(/^(?:focus(?: on)?|expand|open) (?:the )?(this|first|second|third|fourth|fifth|sixth|last) card$/)?.[1];
  const index = command === "next card" ? active + 1 : command === "previous card" ? active - 1 :
    card === "last" ? count - 1 : card === "this" ? active : card ? ordinal.indexOf(card) : -1;
  if (index >= 0 && index < count) return { card: index };
}
