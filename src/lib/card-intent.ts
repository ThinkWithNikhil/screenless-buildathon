export type CardIntent = "append" | "update" | "replace" | "reset";

function spoken(question: string) {
  // The reviewed choices after this line are data. A place or option may
  // contain words like “another card” or a number meant for a different use.
  if (/^update this card using the submitted form\b/i.test(question.trim())) return "update this card";
  return question.normalize("NFKC").toLowerCase().replace(/[’']/g, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()
    .replace(/^(?:hey )?screenless /, "").replace(/^please /, "")
    .replace(/^(?:can|could|would|will) (?:you|we) (?:please )?/, "");
}

const subject = "(?:this|that|it|the (?:[\\p{L}\\p{N}]+ ){0,5}(?:card|one)|card (?:number )?\\w+)";
const swap = new RegExp("^(?:replace|swap out|redo|rebuild|redesign) " + subject + "\\b", "u");
const convert = new RegExp("^(?:turn|convert|transform) " + subject + " (?:card )?(?:into|to) ", "u");
const representation = new RegExp("^(?:show|render|make) " + subject +
  " (?:card )?(?:as |into |on )?(?:a |an )?(?:chart|map|table|timeline|diagram|gallery|list|checklist)\\b", "u");
const refine = new RegExp("^(?:make|keep|show|render) " + subject +
  " (?:card )?(?:shorter|longer|simpler|more|less|concise|compact|clearer|for|only|instead|narrower|wider|smaller|larger|bigger)\\b", "u");

const day = /^(?:no |(?:actually )?make (?:this|that|it) (?:for |about )?)(?:today|tomorrow|saturday|sunday|monday|tuesday|wednesday|thursday|friday)\b/;

// Only a reference to the current object can overrule a different target
// selected by the model. A named subject can be anywhere on the board.
const current = /^(?:no |i meant |correction )|\b(?:this|that|it|these|those)\b/;
export const currentReference = (question: string) => current.test(spoken(question));

// The browser and prompt agree on explicit placement requests. Leave
// ambiguous follow-ups to Scene, especially short answers to a question.
export function cardIntent(question: string): CardIntent | undefined {
  const s = spoken(question);
  if (/^(?:start (?:over|fresh|from scratch)|(?:clear|reset) (?:this |the |my )?(?:board|workspace|screen)|(?:open |start )?(?:a )?(?:fresh|new) (?:workspace|board))\b/.test(s))
    return "reset";
  // A negative mention of a new card is a correction. Avoid applying the
  // positive "new card" rule to e.g. “Don't create a new card, just edit it”.
  if (/\b(?:dont|do not|without) (?:make|making|create|creating|add|adding|open|opening) (?:a )?(?:new|another|separate) card\b/.test(s))
    return swap.test(s) || convert.test(s) || representation.test(s) ? "replace" : "update";
  if (swap.test(s)) return "replace";
  if (/\b(?:new|separate|another|additional) (?:card|widget|panel)\b|\b(?:alongside|next to|beside) (?:this|that|it|the)\b/.test(s) ||
      /\b(?:keep|leave) (?:this|that|the original|the old|both) (?:one|card|visible|as is|cards|and)\b/.test(s))
    return "append";
  if (convert.test(s) || representation.test(s)) return "replace";
  // Recognize an edit whose subject is a field on a numbered card before
  // allocating space. A date or an item number alone isn't a card reference.
  if (/^change (?:the )?(?:title|date|heading|budget|time|name|destination|price) (?:of|on|in) (?:the )?/.test(s)
      && cardSlot(s, 0) !== undefined) return "update";
  if (refine.test(s) || day.test(s) ||
      /^(?:(?:no )?i meant|correction|actually (?:make|change|use|it should be)) /.test(s) ||
      /^(?:edit|revise|update|correct|rewrite|shorten|simplify|reformat|refresh) (?:this|it|that|the|card)\b/.test(s) ||
      /^change (?:this|that|it|the (?:title|date|heading|budget)) to /.test(s) ||
      /^(?:add|remove|insert) .{1,64} (?:to|from|in) (?:it|this|that|the (?:card|list|plan|itinerary))\b/.test(s) ||
      /^(?:remove|exclude|hide) (?:the )?.{1,40} ones$/.test(s))
    return "update";
  // Don't force every question, search or recommendation to append. A
  // follow-up can refine the existing result even when posed as a question.
  if (/^(?:what is|who is|whats|whos) /.test(s) && !current.test(s)) return "append";
}

// Spoken numbers are positions in the current board, not cloud turn IDs.
export function cardSlot(question: string, count: number) {
  const s = spoken(question);
  if (/\b(?:this|that|selected|focused|current) card\b/.test(s)) return;
  const ordinal = /\b(first|second|third|fourth|fifth|sixth|last|middle|\d+(?:st|nd|rd|th)) (?:card|one)\b/.exec(s)?.[1];
  if (ordinal === "last") return count - 1;
  if (ordinal === "middle") return count % 2 ? (count - 1) / 2 : -1;
  const cardinal = /\bcard (?:number )?(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b/.exec(s)?.[1];
  const value = ordinal ?? cardinal;
  if (!value) return;
  const n = parseInt(value, 10);
  if (Number.isFinite(n)) return n - 1;
  return (ordinal ? ["first", "second", "third", "fourth", "fifth", "sixth"] :
    ["one", "two", "three", "four", "five", "six"]).indexOf(value);
}
