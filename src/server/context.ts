import { AIMessage, HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { parseMessage } from "@openuidev/lang-core";
import { cardIntent } from "../lib/card-intent";

type RequestContext = {
  question: string;
  visibleTurns?: number[];
  focusedIndex?: number;
  onScreen?: number[];
};

function clipped(text: string, limit: number) {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

// The conversation store stays append-only. Select the final answer in
// each completed turn and keep its *original* 1-based identity even when
// a preceding turn failed or had several model and tool round trips.
function completed(history: BaseMessage[], wanted?: Set<number>) {
  const turns = new Map<number, { question: string; answer: string }>();
  let number = 0;
  let prompt: HumanMessage | undefined;
  for (const message of history) {
    if (HumanMessage.isInstance(message)) {
      number++;
      prompt = !wanted || wanted.has(number) ? message : undefined;
    } else if (prompt && AIMessage.isInstance(message)) {
      if (message.tool_calls?.length || message.invalid_tool_calls?.length) {
        turns.delete(number);
        continue;
      }
      const text = message.text;
      if (!text || text.length > 256 * 1024) continue;
      const answer = parseMessage(text).content.trim();
      if (answer) turns.set(number, { question: prompt.text, answer });
    }
  }
  return turns;
}

// Recover card contents from the verified conversation, never from a
// browser-provided title or program. Keep previous tool results, arguments,
// message metadata and the Composio session ID out of the model window.
export function modelContext(history: BaseMessage[], input: RequestContext) {
  const messages: BaseMessage[] = [];
  const { visibleTurns, onScreen, focusedIndex } = input;
  if (!history.length || cardIntent(input.question) === "reset") return { messages, cards: [] };
  const turns = completed(history, visibleTurns && new Set(visibleTurns));
  // Older clients have no board. Reconstruct at most two complete pairs
  // without replaying arbitrary history or orphaned tool calls.
  if (!visibleTurns) {
    const previous = focusedIndex === undefined ? [...turns.values()].slice(-2) : [turns.get(focusedIndex + 1)];
    for (const turn of previous) {
      if (turn) messages.push(new HumanMessage(clipped(turn.question, 600)), new AIMessage(clipped(turn.answer, 3600)));
    }
    return { messages, cards: [] };
  }

  // Budget roughly 12k characters for the whole board, independent of
  // conversation length. The focused answer gets a larger share so edits
  // can retain its controls. Other visible cards are peers for comparisons.
  const focus = focusedIndex === undefined ? undefined : focusedIndex + 1;
  const displayed = new Set(onScreen ?? visibleTurns);
  const peers = visibleTurns.filter(turn => turn !== focus && displayed.has(turn) && turns.has(turn));
  const perPeer = Math.min(4200, Math.floor(6600 / Math.max(1, peers.length)));
  const cards = visibleTurns.flatMap((turn, index) => {
    const pair = turns.get(turn);
    if (!pair) return [];
    const active = turn === focus;
    const shown = displayed.has(turn);
    // A folded card can be referenced by its place and subject. Avoid
    // replaying its body, which may contain private account results.
    return [{
      turn, position: index + 1,
      ...(onScreen && { onScreen: shown }),
      question: clipped(pair.question, active ? 720 : shown ? 220 : 72),
      answer: active || shown ? clipped(pair.answer, active ? 4800 : perPeer) : "",
    }];
  });
  return { messages, cards };
}
