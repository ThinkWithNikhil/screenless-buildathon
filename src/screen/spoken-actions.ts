// Explicit local controls only. No free-form button names, model-provided
// actions, account changes, external links, or destructive confirmations.
export type LocalActions = Partial<Record<
  "article" | "skipFocus" | "nextFocus" | "undoFocus" | "firstFocus" | "nextIdea" | "showIdea" | "items" | "reveal" | "question" | "resume" | "saved" |
  "saturday" | "sunday" | "start" | "remember" |
  "nextStep" | "previousStep" | "readStep" | "firstStep" |
  "option1" | "option2" | "option3" | "option4" | "nextQuestion" | "previousQuestion" | "reviewChoices",
  () => void>>;

export function spokenAction(text: string): keyof LocalActions | undefined {
  const command = text.toLowerCase().trim().replace(/’/g, "'").replace(/[.!?,]+$/, "")
    .replace(/^please,? /, "").replace(/,? please$/, "").replace(/\s+/g, " ");
  if (/^(?:open|show)(?: me)? (?:this |that |the )?(?:article|story)$/.test(command)) return "article";
  if (/^(?:hide|dismiss|skip) (?:this|that)(?: item| card)?(?: for today)?$/.test(command)) return "skipFocus";
  if (/^(?:what(?:'s| is) next|next (?:item|priority)|show me the next one)$/.test(command)) return "nextFocus";
  if (/^(?:undo (?:dismissal|hide)|bring (?:it|that) back)$/.test(command)) return "undoFocus";
  if (/^(?:what needs my attention|what matters today|show my priorities)$/.test(command)) return "firstFocus";
  if (/^(?:(?:show|give) me )?(?:another|(?:the )?next) idea$/.test(command)) return "nextIdea";
  if (/^show (?:me )?(?:the |an )?idea$/.test(command)) return "showIdea";
  if (/^(?:go )?back to (?:my |your )?items$/.test(command)) return "items";
  if (/^(?:show|reveal) (?:me )?(?:the )?answer$/.test(command)) return "reveal";
  if (/^(?:show|back to) (?:the )?question$/.test(command)) return "question";
  if (/^(?:open|resume|continue) (?:this |that |the |my )?space$/.test(command)) return "resume";
  if (/^open (?:the |that |this )?saved item$/.test(command)) return "saved";
  if (/^(?:show|view|open) (?:me )?saturday$/.test(command)) return "saturday";
  if (/^(?:show|view|open) (?:me )?sunday$/.test(command)) return "sunday";
  if (/^start (?:this|that)(?: session| timer| idea)?$/.test(command)) return "start";
  if (/^(?:save (?:it|this memory|that memory)|remember (?:it|this|that)|confirm memory)$/.test(command))
    return "remember";
  const option = command.match(/^(?:(?:pick|choose|select) )?option (one|two|three|four|[1-4])$/);
  if (option) {
    const ordinal = Number(option[1]) || ["one", "two", "three", "four"].indexOf(option[1]) + 1;
    return (["option1", "option2", "option3", "option4"] as const)[ordinal - 1];
  }
  if (/^(?:go to |show |read )?(?:the )?next step$/.test(command)) return "nextStep";
  if (/^(?:go to |show |read )?(?:the )?previous step$/.test(command)) return "previousStep";
  if (/^(?:go to |show |read )?(?:the )?first step$/.test(command)) return "firstStep";
  if (/^(?:read|repeat) (?:the |this |that |current )?step$/.test(command)) return "readStep";
  if (command === "next question") return "nextQuestion";
  if (command === "previous question") return "previousQuestion";
  if (/^review (?:my |the )?choices$/.test(command)) return "reviewChoices";
}

type Surface = "home" | "memory" | `form:${string}`;
export type BindActions = (surface: Surface, key: string, actions: LocalActions, reference?: string) => () => void;

// Only attach a Home title to a request that explicitly refers to the item.
// "This weekend", "this city", etc. are independent requests.
export function refersToHome(text: string) {
  return /\b(?:this|that)(?: (?:item|event|meeting|task|overlap|card|idea|appointment|priority|deadline|space|suggestion|story|article|track|playlist|forecast)\b|[.!?,]*$)|\b(?:help me prepare|plan next steps|review (?:the )?overlap)[.!?,]*$/i.test(text.trim());
}

// Snapshot the addressed content at release. Re-read callbacks only if the same
// content is still in front when the transcript arrives.
export function localActions() {
  const views = new Map<Surface, { key: string; actions: LocalActions; reference?: string }>();
  const bind: BindActions = (surface, key, actions, reference) => {
    const view = { key, actions, reference };
    views.set(surface, view);
    return () => { if (views.get(surface) === view) views.delete(surface); };
  };
  function capture(surface: Surface) {
    const visible = views.get(surface);
    if (!visible) return;
    return (text: string, report?: (line: string) => void) => {
      const action = spokenAction(text);
      if (!action || !visible.actions[action]) return;
      const current = views.get(surface);
      if (current?.key !== visible.key || !current.actions[action]) return "changed";
      const line: unknown = current.actions[action]();
      if (typeof line === "string") report?.(line);
      return "handled";
    };
  }
  function captureHome() {
    const visible = views.get("home");
    if (!visible?.reference) return;
    return () => {
      const current = views.get("home");
      return current?.key === visible.key ? current.reference : undefined;
    };
  }
  return { bind, capture, captureHome };
}
